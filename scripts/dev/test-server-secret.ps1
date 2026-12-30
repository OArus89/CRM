# Copies a secret from Windows Credential Manager into a file on the test server, such as the feed
# token for `install.sh --feed-token-file`, for example (from Git Bash):
#
#   pwsh -NoProfile -File scripts/dev/test-server-secret.ps1 motoservice-feed-token .motoservice-feed-token
#
# The secret is a generic credential, created with `cmdkey /generic:<target> /user:<any> /pass`.
# This script writes it straight into the stdin of ssh, which runs `cat` into the file under
# umask 077 as the ssh user, so only that user and root can read it. It is never printed, logged
# or written on this machine. A relative file name is taken from the ssh user's home folder.
# Remove the file once it has served.
#
# ssh: see test-server-common.ps1; -Ssh overrides it. It must know the host alias.
param(
    [Parameter(Mandatory = $true, Position = 0)][string]$CredentialTarget,
    [Parameter(Mandatory = $true, Position = 1)][string]$RemoteFile,
    [string]$HostAlias = 'ladoga-staging',
    [string]$Ssh = ''
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'test-server-common.ps1')

$secret = [DevCredential]::Read($CredentialTarget)
if ([string]::IsNullOrEmpty($secret)) {
    [Console]::Error.WriteLine("No secret in the generic Windows credential '$CredentialTarget'.")
    exit 1
}

# rm first: cat would keep the mode of a file that is already there.
$file = ConvertTo-ShSingleQuoted $RemoteFile
$code = Invoke-SshWithSecret (Resolve-DevSsh $Ssh) $HostAlias "umask 077 && rm -f -- $file && cat > $file" $secret
$secret = $null
exit $code
