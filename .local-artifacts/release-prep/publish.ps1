$ErrorActionPreference = 'Stop'
$repo = 'M2AF/Magic-Money-Wallet'
$releaseSha = (git rev-parse HEAD).Trim()
$tag = 'v0.11.3'
$artifactDir = Join-Path $PWD '.local-artifacts/release-prep'
function Run-GhJson([string[]] $GhArgs) {
  $jsonText = & gh @GhArgs
  if ($LASTEXITCODE -ne 0) { throw "gh failed: $($GhArgs -join ' ')" }
  return $jsonText | ConvertFrom-Json
}
function Wait-Run([string] $Workflow, [string] $Sha) {
  $lastStatus = ''
  for ($attempt = 0; $attempt -lt 240; $attempt++) {
    $runs = Run-GhJson @('run','list','--repo',$repo,'--workflow',$Workflow,'--limit','10','--json','databaseId,headSha,status,conclusion,url')
    $run = $runs | Where-Object { $_.headSha -eq $Sha } | Select-Object -First 1
    if ($run) {
      $run | ConvertTo-Json | Set-Content (Join-Path $artifactDir "$Workflow.status.json")
      $statusText = "$Workflow run $($run.databaseId): $($run.status) $($run.conclusion)"
      if ($statusText -ne $lastStatus) { Write-Output $statusText; $lastStatus = $statusText }
      if ($run.status -eq 'completed') {
        if ($run.conclusion -ne 'success') {
          & gh run view $run.databaseId --repo $repo --log-failed | Set-Content (Join-Path $artifactDir "$Workflow.failed.log")
          throw "$Workflow failed: $($run.url)"
        }
        return $run
      }
    }
    Start-Sleep -Seconds 15
  }
  throw "Timed out waiting for $Workflow at $Sha"
}
$ciResult = Wait-Run 'ci.yml' $releaseSha
Write-Output "CI passed: $($ciResult.url)"
$remoteSha = (& gh api "repos/$repo/git/ref/heads/main" --jq .object.sha).Trim()
if ($LASTEXITCODE -ne 0 -or $remoteSha -ne $releaseSha) { throw 'Remote main changed; stop before tag.' }
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
if ("v$version" -ne $tag) { throw 'Version and tag differ.' }
$dirtyTracked = @(git status --porcelain --untracked-files=no)
if ($dirtyTracked.Count -gt 0) { throw "Tracked tree changed: $dirtyTracked" }
$existingTag = git tag --list $tag
if (!$existingTag) { git tag $tag $releaseSha; if ($LASTEXITCODE -ne 0) { throw 'Tag failed.' } }
$tagSha = (git rev-list -n 1 $tag).Trim()
if ($tagSha -ne $releaseSha) { throw 'Tag points to unexpected SHA.' }
git status --short
git push origin $tag
if ($LASTEXITCODE -ne 0) { throw 'Tag push failed.' }
Write-Output "Pushed $tag at $releaseSha"
$releaseResult = Wait-Run 'release.yml' $releaseSha
Write-Output "Release build passed: $($releaseResult.url)"
$notesText = (Get-Content docs/RELEASE-0.11.3.md -Raw) -split '## Release preparation', 2
$notesPath = Join-Path $artifactDir 'release-notes.md'
Set-Content $notesPath $notesText[0].Trim()
& gh release edit $tag --repo $repo --title 'Magic Money - Version 0.11.3' --notes-file $notesPath
if ($LASTEXITCODE -ne 0) { throw 'Release notes update failed.' }
$release = Run-GhJson @('release','view',$tag,'--repo',$repo,'--json','tagName,isDraft,isPrerelease,url,assets,publishedAt')
$release | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $artifactDir 'published-release.json')
if ($release.isDraft) { throw 'Release is still a draft.' }
$patterns = @('Setup.*\.exe$','\.dmg$','-mac\.zip$','\.AppImage$','\.deb$','^latest\.yml$','^latest-mac\.yml$','^latest-linux\.yml$','^magicmoney-android-.*\.apk$','^magicmoney-android-.*\.aab$','^magicmoney-extension-.*\.zip$')
foreach ($pattern in $patterns) { if (!($release.assets.name -match $pattern)) { throw "Missing asset: $pattern" } }
Write-Output "PUBLISHED: $($release.url)"
$release.assets | Select-Object name,size | Format-Table
