# Runs one command as root on the test server, for example (from Git Bash):
#
#   pwsh -NoProfile -File scripts/dev/test-server-sudo.ps1 'systemctl status motoservice'
#
# The owner's sudo password comes from Windows Credential Manager (a generic
# entry, target "ladoga-staging"). This script writes it straight into the
# stdin of the ssh process it starts, as UTF-8 bytes, and never to any output,
# file or log. On the server, `sudo -k` always consumes the password line, and
# the command itself runs with stdin from /dev/null, so it can never read it.
#
# The command is interpreted by sh on the server: quote it as for sh. It can't
# be interactive; give scripts their answers as flags.
param(
    [Parameter(Mandatory = $true, Position = 0)][string]$Command,
    [string]$HostAlias = 'ladoga-staging',
    [string]$CredentialTarget = 'ladoga-staging'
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
    public static string Read(string target) {
        IntPtr p;
        if (!CredRead(target, 1 /* CRED_TYPE_GENERIC */, 0, out p)) return null;
        try {
            CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
            if (c.CredentialBlob == IntPtr.Zero || c.CredentialBlobSize == 0) return "";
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

$startInfo = [System.Diagnostics.ProcessStartInfo]::new((Get-Command ssh -CommandType Application | Select-Object -First 1).Source)
foreach ($argument in @('-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', $HostAlias, $remote)) {
    $startInfo.ArgumentList.Add($argument)
}
$startInfo.UseShellExecute = $false
$startInfo.RedirectStandardInput = $true

$process = [System.Diagnostics.Process]::Start($startInfo)
try {
    $bytes = [System.Text.UTF8Encoding]::new($false).GetBytes($secret + "`n")
    $process.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
    $process.StandardInput.BaseStream.Flush()
} finally {
    $process.StandardInput.Close()
    $secret = $null
}
$process.WaitForExit()
exit $process.ExitCode
