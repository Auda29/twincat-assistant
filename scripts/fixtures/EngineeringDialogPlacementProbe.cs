using System;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Threading;
using TwinCatAssistant.Native;
using Screen = System.Windows.Forms.Screen;

// Invisible, standalone native HWNDs only. No IDE attachment, provider or PLC.
internal static class EngineeringDialogPlacementProbe
{
    private static int checks;

    [STAThread]
    private static int Main()
    {
        try
        {
            var owner = new Window { Width = 900, Height = 700, Opacity = 0, ShowActivated = false,
                ShowInTaskbar = false, WindowStartupLocation = WindowStartupLocation.Manual };
            var unrelated = new Window { Width = 400, Height = 300, Opacity = 0, ShowActivated = false, ShowInTaskbar = false };
            try
            {
                owner.Show(); unrelated.Show();
                var handle = new WindowInteropHelper(owner).Handle;
                var other = new WindowInteropHelper(unrelated).Handle;
                Check(NativeDialogOwner.Resolve(() => handle, () => other) == handle, "bound shell wins over another window");
                Check(NativeDialogOwner.Resolve(() => { throw new InvalidOperationException(); }, () => handle) == handle,
                    "failed shell service uses the bound fallback");
                Check(NativeDialogOwner.Resolve(() => IntPtr.Zero, () => new IntPtr(1), () => handle) == handle,
                    "missing/stale handles are skipped");
                var floating = new Window { Owner = owner, Opacity = 0, ShowActivated = false, ShowInTaskbar = false };
                try
                {
                    floating.Show();
                    Check(NativeDialogOwner.Resolve(() => new WindowInteropHelper(floating).Handle) == handle,
                        "floating tool window resolves to its IDE owner");
                }
                finally { floating.Close(); }
                var foreign = GetShellWindow();
                Check(NativeDialogOwner.Resolve(() => foreign) == IntPtr.Zero, "another process cannot own an approval");
                var child = CreateWindowEx(0, "STATIC", "", 0x40000000, 0, 0, 10, 10, handle, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
                try { Check(child != IntPtr.Zero && NativeDialogOwner.Resolve(() => child) == handle, "child visual resolves to its root window"); }
                finally { if (child != IntPtr.Zero) DestroyWindow(child); }

                var shown = false;
                var unowned = NewDialog(false);
                unowned.Loaded += (sender, args) => shown = true;
                Check(!NativeDialogOwner.ShowDialog(unowned, IntPtr.Zero) && !shown, "missing owner refuses without displaying approval");
                unowned.Close();
                var staleOwner = new Window { Opacity = 0, ShowActivated = false, ShowInTaskbar = false };
                var stale = new WindowInteropHelper(staleOwner).EnsureHandle();
                staleOwner.Close();
                var staleDialog = NewDialog(false);
                Check(!NativeDialogOwner.ShowDialog(staleDialog, stale), "destroyed owner refuses approval");
                staleDialog.Close();

                foreach (var screen in Screen.AllScreens)
                {
                    var work = screen.WorkingArea;
                    Check(SetWindowPos(handle, IntPtr.Zero, work.Left + 30, work.Top + 30,
                        Math.Min(900, work.Width - 60), Math.Min(700, work.Height - 60), 0x14), "move fixture owner to " + screen.DeviceName);
                    Console.WriteLine("DISPLAY " + screen.DeviceName + " primary=" + screen.Primary + " dpi=" + GetDpiForWindow(handle));
                    // The same owner HWND moves between displays; no cached monitor is allowed.
                    Verify(owner, false, false, "fixed diff / cancel");
                    Verify(owner, true, true, "content-sized consent / approve");
                    Verify(owner, false, false, "diff after another profile switch");
                    Verify(owner, false, false, "oversized review", oversized: true);
                    Check(SetWindowPos(handle, IntPtr.Zero, work.Right - 80, work.Bottom - 80, 500, 400, 0x14),
                        "move owner partly beyond display edge");
                    Verify(owner, false, false, "edge-clamped review");
                }
            }
            finally { unrelated.Close(); owner.Close(); }
            Console.WriteLine("PASS " + checks + " dialog placement checks (" + (IntPtr.Size * 8) + "-bit, " + Screen.AllScreens.Length + " displays)");
            return 0;
        }
        catch (Exception error) { Console.Error.WriteLine(error); return 1; }
    }

    private static Window NewDialog(bool sizeToContent)
    {
        var dialog = new Window { Width = 780, Height = 650, Opacity = 0, ShowActivated = false,
            Content = new StackPanel { Children = { new TextBlock { Text = "Synthetic approval" }, new Button { Content = "Cancel", IsCancel = true } } } };
        if (sizeToContent) dialog.SizeToContent = SizeToContent.Height;
        return dialog;
    }

    private static void Verify(Window owner, bool sizeToContent, bool accept, string name, bool oversized = false)
    {
        var ownerHandle = new WindowInteropHelper(owner).Handle;
        var dialog = NewDialog(sizeToContent);
        if (oversized) { dialog.Width = 5000; dialog.Height = 3000; }
        Exception failure = null;
        var observed = false;
        var timeout = new DispatcherTimer { Interval = TimeSpan.FromSeconds(5) };
        timeout.Tick += (sender, args) => { failure = new Exception("Dialog placement fixture timed out"); dialog.DialogResult = false; };
        dialog.ContentRendered += (sender, args) =>
        {
            try
            {
                var handle = new WindowInteropHelper(dialog).Handle;
                Check(GetWindow(handle, 4) == ownerHandle, name + ": native owner is exact IDE window"); // GW_OWNER
                Check(!IsWindowEnabled(ownerHandle), name + ": owner remains disabled during modal approval");
                Check(!dialog.ShowInTaskbar, name + ": no independent taskbar entry");
                Check(MonitorFromWindow(handle, 2) == MonitorFromWindow(ownerHandle, 2), name + ": owner monitor");
                Rect actual;
                Check(GetWindowRect(handle, out actual), name + ": native dialog bounds");
                var info = new MonitorInfo { Size = Marshal.SizeOf(typeof(MonitorInfo)) };
                Check(GetMonitorInfo(MonitorFromWindow(ownerHandle, 2), ref info), name + ": owner working area");
                Check(actual.Left >= info.Work.Left && actual.Top >= info.Work.Top
                    && actual.Right <= info.Work.Right && actual.Bottom <= info.Work.Bottom, name + ": fully inside working area");
                observed = true;
            }
            catch (Exception error) { failure = error; }
            finally { dialog.DialogResult = failure == null && accept; }
        };
        timeout.Start();
        bool result;
        try { result = NativeDialogOwner.ShowDialog(dialog, NativeDialogOwner.Resolve(() => ownerHandle)); }
        finally { timeout.Stop(); dialog.Close(); }
        if (failure != null) throw failure;
        Check(observed && result == accept, name + ": explicit approval/cancellation result preserved");
        Check(IsWindowEnabled(ownerHandle), name + ": owner enabled after closing");
    }

    private static void Check(bool condition, string name)
    {
        if (!condition) throw new InvalidOperationException(name);
        checks++;
    }

    [StructLayout(LayoutKind.Sequential)] private struct Rect { internal int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] private struct MonitorInfo { internal int Size; internal Rect Monitor, Work; internal uint Flags; }
    [DllImport("user32.dll")] private static extern IntPtr GetShellWindow();
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr handle);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr handle, uint command);
    [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr handle, uint flags);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr handle, out Rect rect);
    [DllImport("user32.dll", CharSet = CharSet.Auto)] private static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr handle);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr handle, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Auto)] private static extern IntPtr CreateWindowEx(uint ex, string type, string name, uint style,
        int x, int y, int width, int height, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);
    [DllImport("user32.dll")] private static extern bool DestroyWindow(IntPtr handle);
}
