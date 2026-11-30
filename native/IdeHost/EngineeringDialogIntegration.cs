using System;
using System.Windows;
using System.Windows.Interop;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Shell.Interop;

namespace TwinCatAssistant.Native
{
    public sealed partial class AssistantControl
    {
        private bool ShowEngineeringDialog(Window dialog)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            var owner = NativeDialogOwner.Resolve(EngineeringShellDialogOwner, EngineeringDteDialogOwner, EngineeringVisualDialogOwner);
            return NativeDialogOwner.ShowDialog(dialog, owner);
        }

        private IntPtr EngineeringShellDialogOwner()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            var shell = _engineeringGetService?.Invoke(typeof(SVsUIShell)) as IVsUIShell;
            IntPtr handle;
            return shell != null && shell.GetDialogOwnerHwnd(out handle) >= 0 ? handle : IntPtr.Zero;
        }

        private IntPtr EngineeringDteDialogOwner()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            if (_boundDte == null) return IntPtr.Zero;
#if HOST_X86
            return new IntPtr(_boundDte.MainWindow.HWnd);
#else
            return _boundDte.MainWindow.HWnd;
#endif
        }

        private IntPtr EngineeringVisualDialogOwner()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            return (PresentationSource.FromVisual(this) as HwndSource)?.Handle ?? IntPtr.Zero;
        }
    }
}
