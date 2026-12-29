# Runs one command as root on the test server, for example (from Git Bash):
#
#   pwsh -NoProfile -File scripts/dev/test-server-sudo.ps1 'systemctl status motoservice'
#
# The owner's sudo password comes from Windows Credential Manager: a generic
# entry created with `cmdkey /generic:ladoga-staging /user:trakx /pass`, which
# stores it as UTF-16. This script writes it straight into the stdin of the ssh
# process it starts, as UTF-8 bytes, and never to any output, file or log.
# On the server, `sudo -k -S` asks for it even when credentials are cached, and
# the command itself runs after `exec </dev/null`, so the command never sees
# the password, even when sudo doesn't ask for it (a NOPASSWD rule).
#
# The command is interpreted by sh on the server: quote it as for sh. It can't
# be interactive; give scripts their answers as flags.
#
# ssh: Git for Windows' ssh when installed (the one Git Bash uses), otherwise
# the first ssh on PATH; -Ssh overrides it. It must know the host alias.
param(
    [Parameter(Mandatory = $true, Position = 0)][string]$Command,
    [string]$HostAlias = 'ladoga-staging',
    [string]$CredentialTarget = 'ladoga-staging',
    [string]$Ssh = ''
)

$ErrorActionPreference = 'Stop'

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

$secret = [DevCredential]::Read($CredentialTarget)
if ([string]::IsNullOrEmpty($secret)) {
    [Console]::Error.WriteLine("No password in the generic Windows credential '$CredentialTarget'.")
    exit 1
}

# `exec </dev/null` first, so every part of a compound command sees an empty stdin.
$remote = "sudo -k -S -p '' sh -c " + (ConvertTo-ShSingleQuoted "exec </dev/null; $Command")

if (-not $Ssh) {
    # Git for Windows keeps ssh in <root>\usr\bin, and git.exe in <root>\cmd,
    # <root>\bin or <root>\mingw64\bin.
    $git = Get-Command git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -ne $git) {
        foreach ($up in @('..', '..\..')) {
            $candidate = [System.IO.Path]::GetFullPath((Join-Path (Split-Path $git.Source) "$up\usr\bin\ssh.exe"))
            if (Test-Path $candidate) { $Ssh = $candidate; break }
        }
    }
    if (-not $Ssh) { $Ssh = (Get-Command ssh -CommandType Application | Select-Object -First 1).Source }
}

$startInfo = [System.Diagnostics.ProcessStartInfo]::new($Ssh)
foreach ($argument in @('-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', $HostAlias, $remote)) {
    $startInfo.ArgumentList.Add($argument)
}
$startInfo.UseShellExecute = $false
$startInfo.RedirectStandardInput = $true

$process = [System.Diagnostics.Process]::Start($startInfo)
$bytes = $null
$writeFailed = $false
try {
    $bytes = [System.Text.UTF8Encoding]::new($false).GetBytes($secret + "`n")
    $process.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
    $process.StandardInput.BaseStream.Flush()
} catch {
    # ssh exited before reading stdin (unreachable host, refused key, unknown
    # alias). Its own message and exit code explain why; report those.
    $writeFailed = $true
} finally {
    if ($null -ne $bytes) { [Array]::Clear($bytes, 0, $bytes.Length) }
    try { $process.StandardInput.Close() } catch { $writeFailed = $true }
    $secret = $null
}
$process.WaitForExit()
if ($writeFailed -and $process.ExitCode -eq 0) { exit 1 }
exit $process.ExitCode
