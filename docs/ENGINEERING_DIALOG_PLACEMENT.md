# Engineering dialog ownership and monitor placement

## Unreleased fix, 2026-11-30

Beta 12's engineering windows used `CenterScreen` without a native owner. Its
Editor activation and legacy build confirmation also used ownerless message
boxes. Windows could therefore display a consent or diff on another monitor.

The source fix binds engineering dialogs to the current Assistant window's IDE
instance. It covers Editor activation, source edit and rollback diffs, object
creation, build approval, manual Debug consent and creation recovery.

The host resolves the owner immediately before showing each dialog:

1. The bound shell's `IVsUIShell.GetDialogOwnerHwnd`.
2. The bound DTE's main window.
3. The control's native presentation root when hosted without IDE services.

Only valid windows in the current process are accepted. Child windows resolve
to their native root; visible owners are followed for floating tool windows,
without choosing WPF's hidden application window. The implementation never
uses the foreground window, cursor position or another process's main window.
If no valid owner exists, confirmation is refused without opening an unowned
dialog.

Each dialog has a native owner, uses `CenterOwner` and has no independent
taskbar entry. After WPF sizes its contents, the helper centers it over the
owner and clamps its native bounds to that monitor's working area. Oversized
reviews are limited to the available area. Positioning uses a temporary
thread DPI context where available and restores it immediately; it does not
change the IDE's process DPI mode. Ownership is resolved afresh after moving
the IDE or switching profiles.

Existing cancellation, approval expiry, context revalidation and per-operation
authorization remain in place. Placement alone cannot approve an operation.

## Verification

```powershell
powershell.exe -NoProfile -File scripts/Test-EngineeringDialogPlacement.ps1 `
  -DotNetRoot 'C:\path\to\pinned-dotnet'
```

The fixture compiles the production placement helper into separate x86 and x64
Windows processes. Its invisible native windows exercise every available
monitor, moving the same owner between displays. It checks native ownership,
modal disabling/re-enabling, approval/cancellation results, content-sized
consents, large diffs, edge placement, floating owners and missing/destroyed/
foreign-process owners. No IDE, provider or PLC is accessed. The fixture is
also included in the Windows lifecycle CI job.

On the development machine, **102 checks passed in each architecture** across
two monitors, including the non-primary display. Both reported 96 DPI; mixed
monitor scaling and negative-coordinate layouts still need separate acceptance.
Both Release host builds passed, together with **1,343 native regressions** and
**123 WPF/WebView2 startup checks**. The native startup fixture also checks the
actual creation recovery dialog's owner through the compiled host; its three
backend startup checks passed as well.

The published Beta 12 installer is unchanged. Acceptance of the Editor consent
and diff flow in the installed IDE remains a separate check before new feature
work. It must include moving the IDE between monitors and, where available,
different display scales and a floating Assistant pane.
