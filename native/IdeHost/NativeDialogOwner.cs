using System;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;

namespace TwinCatAssistant.Native
{
    internal static class NativeDialogOwner
    {
        // Resolve on every display, not at profile activation: the IDE may have
        // moved. Never substitute the foreground window or another IDE process.
        internal static IntPtr Resolve(params Func<IntPtr>[] candidates)
        {
            foreach (var candidate in candidates)
            {
                try
                {
                    var handle = candidate();
                    if (!IsLocalWindow(handle)) continue;
                    var root = GetAncestor(handle, 2); // GA_ROOT
                    if (!IsLocalWindow(root)) continue;
                    // Follow visible owners for floating tool windows, but stop
                    // before WPF's hidden application/parking HWND.
                    for (var depth = 0; depth < 16; depth++)
                    {
                        var parent = GetWindow(root, 4); // GW_OWNER
                        if (!IsLocalWindow(parent) || !IsWindowVisible(parent)) break;
                        root = parent;
                    }
                    return root;
                }
                catch { } // An unavailable shell service may still have a DTE/visual fallback.
            }
            return IntPtr.Zero;
        }

        internal static bool ShowDialog(Window dialog, IntPtr owner)
        {
            dialog.Dispatcher.VerifyAccess();
            if (!IsLocalWindow(owner)) return false;
            new WindowInteropHelper(dialog).Owner = owner;
            dialog.ShowInTaskbar = false;
            dialog.WindowStartupLocation = WindowStartupLocation.CenterOwner;
            RoutedEventHandler place = (sender, args) =>
            {
                // HWND rectangles are physical pixels. Position only after WPF
                // has sized the content, so mixed DPI and SizeToContent dialogs
                // use their actual dimensions. Keep the review on the IDE's
                // monitor even when its owner straddles a display boundary.
                if (!Place(dialog, owner)) dialog.DialogResult = false;
            };
            dialog.Loaded += place;
            try { return dialog.ShowDialog() == true; }
            finally { dialog.Loaded -= place; }
        }

        private static bool Place(Window dialog, IntPtr owner)
        {
            // GetWindowRect is DPI-virtualized. Query and place in one explicit
            // physical coordinate space without changing the IDE's DPI mode.
            var previous = IntPtr.Zero;
            try
            {
                try { previous = SetThreadDpiAwarenessContext(new IntPtr(-4)); } // PER_MONITOR_AWARE_V2
                catch (EntryPointNotFoundException) { } // Older Windows uses its existing coordinate space.
                return PlaceInScreenCoordinates(dialog, owner);
            }
            finally { if (previous != IntPtr.Zero) SetThreadDpiAwarenessContext(previous); }
        }

        private static bool PlaceInScreenCoordinates(Window dialog, IntPtr owner)
        {
            if (!IsLocalWindow(owner)) return false;
            var monitor = MonitorFromWindow(owner, 2); // MONITOR_DEFAULTTONEAREST
            var info = new MonitorInfo { Size = Marshal.SizeOf(typeof(MonitorInfo)) };
            Rect ownerRect, dialogRect;
            var handle = new WindowInteropHelper(dialog).Handle;
            if (monitor == IntPtr.Zero || !GetMonitorInfo(monitor, ref info)
                || !GetWindowRect(owner, out ownerRect) || !GetWindowRect(handle, out dialogRect)) return false;
            var work = info.Work;
            var width = Math.Min(dialogRect.Right - dialogRect.Left, work.Right - work.Left);
            var height = Math.Min(dialogRect.Bottom - dialogRect.Top, work.Bottom - work.Top);
            if (width <= 0 || height <= 0) return false;
            var left = Math.Max(work.Left, Math.Min(work.Right - width,
                ownerRect.Left + (ownerRect.Right - ownerRect.Left - width) / 2));
            var top = Math.Max(work.Top, Math.Min(work.Bottom - height,
                ownerRect.Top + (ownerRect.Bottom - ownerRect.Top - height) / 2));
            return SetWindowPos(handle, IntPtr.Zero, left, top, width, height, 0x0014); // NOZORDER | NOACTIVATE
        }

        private static bool IsLocalWindow(IntPtr handle)
        {
            uint pid;
            return handle != IntPtr.Zero && IsWindow(handle)
                && GetWindowThreadProcessId(handle, out pid) != 0 && pid == GetCurrentProcessId();
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct Rect { internal int Left, Top, Right, Bottom; }
        [StructLayout(LayoutKind.Sequential)]
        private struct MonitorInfo { internal int Size; internal Rect Monitor, Work; internal uint Flags; }
        [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr handle);
        [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr handle, uint flags);
        [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr handle, uint command);
        [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr handle);
        [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr handle, out uint pid);
        [DllImport("kernel32.dll")] private static extern uint GetCurrentProcessId();
        [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr handle, uint flags);
        [DllImport("user32.dll", CharSet = CharSet.Auto)] private static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
        [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr handle, out Rect rect);
        [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr handle, IntPtr insertAfter, int x, int y, int width, int height, uint flags);
        [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    }
}
