function Read-MsiEmbeddedSignature([string]$File) {
    if (-not ('AssistantRelease.MsiSignature' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

namespace AssistantRelease
{
    public static class MsiSignature
    {
        private const int ReadExclusive = 0x10;
        private const int ReadDenyWrite = 0x20;

        [ComImport, Guid("0000000B-0000-0000-C000-000000000046")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IStorage
        {
            // CreateStream precedes OpenStream in the IStorage vtable.
            void CreateStream([MarshalAs(UnmanagedType.LPWStr)] string name,
                int mode, int reserved1, int reserved2, out IStream stream);
            void OpenStream([MarshalAs(UnmanagedType.LPWStr)] string name,
                IntPtr reserved1, int mode, int reserved2, out IStream stream);
        }

        [DllImport("ole32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, PreserveSig = false)]
        private static extern void StgOpenStorage(string name, IntPtr priority,
            int mode, IntPtr exclude, int reserved, out IStorage storage);

        public static byte[] Read(string path)
        {
            IStorage storage;
            StgOpenStorage(path, IntPtr.Zero, ReadDenyWrite, IntPtr.Zero, 0, out storage);
            try
            {
                IStream stream;
                storage.OpenStream("\u0005DigitalSignature", IntPtr.Zero, ReadExclusive, 0, out stream);
                try
                {
                    System.Runtime.InteropServices.ComTypes.STATSTG stat;
                    stream.Stat(out stat, 1);
                    if (stat.cbSize <= 0 || stat.cbSize > 16 * 1024 * 1024)
                        throw new InvalidDataException("Invalid MSI signature stream length.");
                    var bytes = new byte[(int)stat.cbSize];
                    IntPtr count = Marshal.AllocHGlobal(sizeof(int));
                    try
                    {
                        stream.Read(bytes, bytes.Length, count);
                        if (Marshal.ReadInt32(count) != bytes.Length)
                            throw new EndOfStreamException("Truncated MSI signature stream.");
                        return bytes;
                    }
                    finally { Marshal.FreeHGlobal(count); }
                }
                finally { Marshal.ReleaseComObject(stream); }
            }
            finally { Marshal.ReleaseComObject(storage); }
        }
    }
}
'@
    }
    try { return ,([AssistantRelease.MsiSignature]::Read($File)) }
    catch { throw [IO.InvalidDataException]::new("Cannot read embedded MSI signature: $File", $_.Exception) }
}
