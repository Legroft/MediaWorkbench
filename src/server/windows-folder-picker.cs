using System;
using System.Runtime.InteropServices;

/// <summary>以资源管理器的目录模式打开 Windows 通用文件对话框。</summary>
public static class MediaWorkbenchFolderPicker
{
    private const int cancelled_hresult = unchecked((int) 0x800704C7);
    private const uint file_system_path = 0x80058000;
    private const string file_open_dialog_class = "DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7";

    /// <summary>返回所选目录的绝对路径。用户取消时返回空值。</summary>
    public static string Show(string title, string confirmLabel, string initialDirectory)
    {
        var owner = GetForegroundWindow();
        var dialogType = Type.GetTypeFromCLSID(new Guid(file_open_dialog_class));
        var dialog = (IFileDialog) Activator.CreateInstance(dialogType);
        try
        {
            FolderOptions options;
            dialog.GetOptions(out options);
            dialog.SetOptions(options | FolderOptions.PickFolders | FolderOptions.ForceFileSystem | FolderOptions.PathMustExist);
            dialog.SetTitle(title);
            dialog.SetOkButtonLabel(confirmLabel);
            SetDefaultFolder(dialog, initialDirectory);

            var result = dialog.Show(owner);
            if (result == cancelled_hresult)
            {
                return null;
            }
            Marshal.ThrowExceptionForHR(result);

            IShellItem folder;
            dialog.GetResult(out folder);
            try
            {
                return folder.GetDisplayName(file_system_path);
            }
            finally
            {
                Marshal.ReleaseComObject(folder);
            }
        }
        finally
        {
            Marshal.ReleaseComObject(dialog);
        }
    }

    private static void SetDefaultFolder(IFileDialog dialog, string path)
    {
        var itemId = typeof(IShellItem).GUID;
        IShellItem folder;
        if (SHCreateItemFromParsingName(path, IntPtr.Zero, ref itemId, out folder) < 0)
        {
            return;
        }
        try
        {
            dialog.SetDefaultFolder(folder);
        }
        finally
        {
            Marshal.ReleaseComObject(folder);
        }
    }

    [Flags]
    private enum FolderOptions : uint
    {
        PickFolders = 0x20,
        ForceFileSystem = 0x40,
        PathMustExist = 0x800
    }

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int SHCreateItemFromParsingName(
        string path, IntPtr bindContext, ref Guid interfaceId, out IShellItem item);

    // COM 接口按 Windows SDK 的方法顺序声明，保留未使用槽位以匹配原生 ABI。
    [ComImport]
    [Guid("42F85136-DB7E-439C-85F1-E4075D135FC8")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileDialog
    {
        [PreserveSig]
        int Show(IntPtr owner);
        void SetFileTypes(uint count, IntPtr types);
        void SetFileTypeIndex(uint index);
        void GetFileTypeIndex(out uint index);
        void Advise(IntPtr events, out uint cookie);
        void Unadvise(uint cookie);
        void SetOptions(FolderOptions options);
        void GetOptions(out FolderOptions options);
        void SetDefaultFolder(IShellItem folder);
        void SetFolder(IShellItem folder);
        void GetFolder(out IShellItem folder);
        void GetCurrentSelection(out IShellItem item);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
        void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void GetResult(out IShellItem item);
    }

    [ComImport]
    [Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem
    {
        void BindToHandler(IntPtr bindContext, ref Guid handlerId, ref Guid interfaceId, out IntPtr result);
        void GetParent(out IShellItem parent);
        [return: MarshalAs(UnmanagedType.LPWStr)]
        string GetDisplayName(uint nameKind);
    }
}
