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
# ssh: see test-server-common.ps1; -Ssh overrides it. It must know the host alias.
param(
    [Parameter(Mandatory = $true, Position = 0)][string]$Command,
    [string]$HostAlias = 'ladoga-staging',
    [string]$CredentialTarget = 'ladoga-staging',
    [string]$Ssh = ''
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'test-server-common.ps1')

$secret = [DevCredential]::Read($CredentialTarget)
if ([string]::IsNullOrEmpty($secret)) {
    [Console]::Error.WriteLine("No password in the generic Windows credential '$CredentialTarget'.")
    exit 1
}

# `exec </dev/null` first, so every part of a compound command sees an empty stdin.
$remote = "sudo -k -S -p '' sh -c " + (ConvertTo-ShSingleQuoted "exec </dev/null; $Command")
$code = Invoke-SshWithSecret (Resolve-DevSsh $Ssh) $HostAlias $remote $secret
$secret = $null
exit $code
