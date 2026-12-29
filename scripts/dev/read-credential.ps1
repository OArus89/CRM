# Writes the secret of a generic Windows Credential Manager entry to stdout,
# for piping straight into another process, for example:
#
#   pwsh -NoProfile -File scripts/dev/read-credential.ps1 ladoga-staging |
#     ssh ladoga-staging 'sudo -S -p "" systemctl status motoservice'
#
# Never redirect its output to a file, a log or the terminal: the secret must
# only ever pass through a pipe.
param([Parameter(Mandatory = $true)][string]$Target)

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

$secret = [DevCredential]::Read($Target)
if ($null -eq $secret) {
    [Console]::Error.WriteLine("No generic credential named '$Target' in Windows Credential Manager.")
    exit 1
}

[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::Out.Write($secret + "`n")
