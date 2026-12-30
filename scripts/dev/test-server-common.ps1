# Shared by the test-server helpers (test-server-sudo.ps1, test-server-secret.ps1); dot-source it.
# It reads a generic credential from Windows Credential Manager, finds the ssh that knows the host
# aliases, and writes a secret straight into the stdin of an ssh process, never to any output, file
# or log.

if (-not ('DevCredential' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class DevCredential {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct CREDENTIAL {
        public int Flags;
        public int Type;
        public IntPtr TargetName;
        public IntPtr Comment;
        public long LastWritten;
        public int CredentialBlobSize;
        public IntPtr CredentialBlob;
        public int Persist;
        public int AttributeCount;
        public IntPtr Attributes;
        public IntPtr TargetAlias;
        public IntPtr UserName;
    }

    [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredRead(string target, int type, int flags, out IntPtr credential);

    [DllImport("advapi32.dll")]
    private static extern void CredFree(IntPtr buffer);

    // Returns null when there is no generic credential with this target name.
    // cmdkey stores the secret as UTF-16; an odd byte count can only be UTF-8.
    public static string Read(string target) {
        IntPtr p;
        if (!CredRead(target, 1 /* CRED_TYPE_GENERIC */, 0, out p)) return null;
        try {
            CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
            if (c.CredentialBlob == IntPtr.Zero || c.CredentialBlobSize == 0) return "";
            if (c.CredentialBlobSize % 2 == 1) {
                byte[] raw = new byte[c.CredentialBlobSize];
                Marshal.Copy(c.CredentialBlob, raw, 0, raw.Length);
                string text = System.Text.Encoding.UTF8.GetString(raw);
                Array.Clear(raw, 0, raw.Length);
                return text;
            }
            return Marshal.PtrToStringUni(c.CredentialBlob, c.CredentialBlobSize / 2);
        } finally {
            CredFree(p);
        }
    }
}
'@
}

function ConvertTo-ShSingleQuoted([string]$Text) {
    return "'" + $Text.Replace("'", "'\''") + "'"
}

# Git for Windows' ssh when installed (the one Git Bash uses), otherwise the first ssh on PATH.
# A path given overrides both.
function Resolve-DevSsh([string]$Ssh) {
    if ($Ssh) { return $Ssh }
    # Git for Windows keeps ssh in <root>\usr\bin, and git.exe in <root>\cmd,
    # <root>\bin or <root>\mingw64\bin.
    $git = Get-Command git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -ne $git) {
        foreach ($up in @('..', '..\..')) {
            $candidate = [System.IO.Path]::GetFullPath((Join-Path (Split-Path $git.Source) "$up\usr\bin\ssh.exe"))
            if (Test-Path $candidate) { return $candidate }
        }
    }
    return (Get-Command ssh -CommandType Application | Select-Object -First 1).Source
}

# Runs REMOTE on HOSTALIAS through ssh, with SECRET and a newline as its stdin, as UTF-8 bytes.
# Returns ssh's exit code, or 1 when ssh exited before taking the secret.
function Invoke-SshWithSecret([string]$Ssh, [string]$HostAlias, [string]$Remote, [string]$Secret) {
    $startInfo = [System.Diagnostics.ProcessStartInfo]::new($Ssh)
    foreach ($argument in @('-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', $HostAlias, $Remote)) {
        $startInfo.ArgumentList.Add($argument)
    }
    $startInfo.UseShellExecute = $false
    $startInfo.RedirectStandardInput = $true

    $process = [System.Diagnostics.Process]::Start($startInfo)
    $bytes = $null
    $writeFailed = $false
    try {
        $bytes = [System.Text.UTF8Encoding]::new($false).GetBytes($Secret + "`n")
        $process.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
        $process.StandardInput.BaseStream.Flush()
    } catch {
        # ssh exited before reading stdin (unreachable host, refused key, unknown
        # alias). Its own message and exit code explain why; report those.
        $writeFailed = $true
    } finally {
        if ($null -ne $bytes) { [Array]::Clear($bytes, 0, $bytes.Length) }
        try { $process.StandardInput.Close() } catch { $writeFailed = $true }
    }
    $process.WaitForExit()
    if ($writeFailed -and $process.ExitCode -eq 0) { return 1 }
    return $process.ExitCode
}
