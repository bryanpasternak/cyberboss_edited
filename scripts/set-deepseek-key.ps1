param(
  [string]$CredentialFile,
  [ValidateSet('DeepSeek', 'GPT')][string]$Provider = 'DeepSeek'
)
$ErrorActionPreference = 'Stop'
if (-not $CredentialFile) {
  $fileName = $Provider.ToLowerInvariant() + '.dpapi'
  $CredentialFile = Join-Path $env:USERPROFILE ".cyberboss\backend-secrets\$fileName"
}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Security
[System.Windows.Forms.Application]::EnableVisualStyles()
$dialog = New-Object System.Windows.Forms.Form
$dialog.Text = "Cyberboss - $Provider Key"
$dialog.Width = 570
$dialog.Height = 240
$dialog.StartPosition = 'CenterScreen'
$dialog.FormBorderStyle = 'FixedDialog'
$dialog.MaximizeBox = $false
$dialog.MinimizeBox = $false
$dialog.TopMost = $true
$label = New-Object System.Windows.Forms.Label
$label.Text = "Paste your $Provider API Key below. It stays on this PC, encrypted`r`nfor your Windows user. It will not be printed or committed to Git."
$label.SetBounds(18, 20, 525, 42)
$inputBox = New-Object System.Windows.Forms.TextBox
$inputBox.UseSystemPasswordChar = $true
$inputBox.SetBounds(18, 75, 515, 28)
$save = New-Object System.Windows.Forms.Button
$save.Text = 'Save securely'
$save.SetBounds(275, 125, 130, 32)
$cancel = New-Object System.Windows.Forms.Button
$cancel.Text = 'Cancel'
$cancel.SetBounds(420, 125, 110, 32)
$cancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
$dialog.AcceptButton = $save
$dialog.CancelButton = $cancel
$save.Add_Click({
  $keyText = $inputBox.Text.Trim()
  if ([string]::IsNullOrWhiteSpace($keyText)) {
    [System.Windows.Forms.MessageBox]::Show('Please paste a key first.', 'Cyberboss') | Out-Null
    return
  }
  try {
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($keyText)
    $encrypted = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    $destination = [System.IO.Path]::GetFullPath($CredentialFile)
    [System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($destination)) | Out-Null
    $record = @{ format = 'dpapi-current-user-v1'; data = [Convert]::ToBase64String($encrypted) } | ConvertTo-Json -Compress
    [System.IO.File]::WriteAllText($destination, $record, (New-Object System.Text.UTF8Encoding($false)))
    [Array]::Clear($bytes, 0, $bytes.Length)
    $keyText = $null
    $inputBox.Clear()
    [System.Windows.Forms.MessageBox]::Show('Saved securely. You can return to the chat.', 'Cyberboss') | Out-Null
    $dialog.DialogResult = [System.Windows.Forms.DialogResult]::OK
    $dialog.Close()
  } catch {
    [System.Windows.Forms.MessageBox]::Show('Could not save the encrypted key. Check the destination permissions.', 'Cyberboss') | Out-Null
  }
})
$dialog.Controls.AddRange(@($label, $inputBox, $save, $cancel))
$dialog.Add_Shown({ $inputBox.Focus() })
try { $null = $dialog.ShowDialog() } finally { $inputBox.Clear(); $dialog.Dispose() }
