using System;
using System.Globalization;
using System.IO;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using Forms = System.Windows.Forms;
using ThreadHelper = Microsoft.VisualStudio.Shell.ThreadHelper;

namespace TwinCatAssistant.Native
{
    public sealed partial class AssistantControl
    {
        private bool _projectDocsAttaching;

        private string ActiveProjectDocsWorkspace() =>
            _mcpEnabled && !_projectSetupPending && HasCurrentChatBinding() ? _projectWorkspace : null;

        private string ProjectDocsStatus(string workspace)
        {
            if (workspace == null) return HostText.Get("ProjectDocsOff");
            try
            {
                var count = ProjectDocsConfigStore.Read(workspace).Folders.Length;
                if (count < 2) return HostText.Get(count == 0 ? "ProjectDocsOff" : "ProjectDocsOneFolder");
                return HostText.Format("ProjectDocsFolderCount", count);
            }
            catch { return HostText.Get("ProjectDocsUnavailable"); }
        }

        private async Task ShowProjectDocsAsync()
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            var workspace = ActiveProjectDocsWorkspace();
            var project = ReadProjectIdentity();
            if (workspace == null || project == null || !project.Equals(_preparedProject)) return;
            try
            {
                var config = ProjectDocsConfigStore.Read(workspace);
                var solutionFolder = ProjectDocsSolutionFolder(project);
                var dialog = new ProjectDocsDialog(config, solutionFolder, (folders, exclusions) =>
                {
                    if (!SameDirectory(workspace, ActiveProjectDocsWorkspace()) || !project.Equals(ReadProjectIdentity()))
                        throw new ProjectDocsException("ProjectDocsProjectChanged");
                    ProjectDocsConfigStore.Write(workspace, folders, exclusions, config.Revision);
                });
                ShowProjectDocsDialog(dialog);
            }
            catch { ShowProjectDocsError("ProjectDocsTitle", HostText.Get("ProjectDocsConfigError")); }
        }

        private static string ProjectDocsSolutionFolder(NativeProjectIdentity project)
        {
            try { return ProjectDocsConfigStore.ValidateFolder(Path.GetDirectoryName(project?.SolutionFile)); }
            catch (Exception error) when (error is ProjectDocsException || error is ArgumentException) { return null; }
        }

        private bool ShowProjectDocsDialog(Window dialog)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            dialog.Resources.MergedDictionaries.Add(Resources);
            dialog.SetResourceReference(BackgroundProperty, "Tc.Background");
            dialog.SetResourceReference(ForegroundProperty, "Tc.Foreground");
            return ShowEngineeringDialog(dialog);
        }

        private void ShowProjectDocsError(string title, string message)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            if (!_disposed) ShowProjectDocsDialog(ProjectDocsDialog.Message(HostText.Get(title), message));
        }

        private bool CanAttachProjectFile() => !_disposed && _chatAdapterReady && !_chatActionPending && !_projectDocsAttaching
            && _chatSelection?.IsSelected == true && _chatSelection.presentationReady && _chatSelection.canAttachFile;

        private async Task AttachProjectFileAsync()
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            if (!CanAttachProjectFile()) return;
            _projectDocsAttaching = true;
            var generation = _chatDocumentGeneration;
            var selection = _chatSelection;
            var failureKey = "ProjectDocsAttachmentFileError";
            try
            {
                var owner = NativeDialogOwner.Resolve(EngineeringShellDialogOwner, EngineeringDteDialogOwner, EngineeringVisualDialogOwner);
                if (owner == IntPtr.Zero) throw new ProjectDocsException(failureKey);
                string path;
                using (var picker = new Forms.OpenFileDialog
                {
                    Title = HostText.Get("ProjectDocsAttachTitle"),
                    Filter = HostText.Get("ProjectDocsAttachmentFilter") + "|" + ProjectDocsAttachment.Filter,
                    CheckFileExists = true, CheckPathExists = true, Multiselect = false,
                    DereferenceLinks = false, RestoreDirectory = true,
                    InitialDirectory = ProjectDocsSolutionFolder(_chatProject) ?? ""
                })
                {
                    if (picker.ShowDialog(new ProjectDocsDialog.DialogHandle(owner)) != Forms.DialogResult.OK) return;
                    path = picker.FileName;
                }

                var filename = Path.GetFileName(path);
                var mimeType = ProjectDocsAttachment.MimeType(filename);
                if (mimeType == null) throw new ProjectDocsException("ProjectDocsAttachmentType");
                var pdf = mimeType == ProjectDocsAttachment.PdfMime;
                var bytes = await Task.Run(() => ProjectDocsAttachment.ReadFile(path, pdf));
                string base64;
                if (pdf)
                {
                    await VerifyProjectFileSelectionAsync(selection, generation);
                    var page = 1;
                    var dimension = ProjectDocsAttachment.StandardDimension;
                    if (!ShowProjectDocsDialog(ProjectDocsDialog.PdfPage(filename, (number, resolution) =>
                    {
                        page = number;
                        dimension = resolution;
                    }))) return;
                    failureKey = "ProjectDocsPdfRenderError";
                    var configuration = ConnectedChatConfiguration();
                    var root = configuration.RepositoryRoot;
                    var script = Path.Combine(root, ProjectDocsAttachment.PdfScript);
                    base64 = await Task.Run(async () =>
                    {
                        using (ProjectDocsPaths.OpenRegularFile(script, FileShare.Read))
                        {
                            NativeInstallationSelection.VerifyPackagedEntry(root, ProjectDocsAttachment.PdfScript, configuration.IsPackagedInstallation);
                            return await ProjectDocsAttachment.RenderPdfAsync(script, bytes, page, dimension);
                        }
                    });
                    var suffix = "-page-" + page.ToString(CultureInfo.InvariantCulture) + ".png";
                    var stem = Path.GetFileNameWithoutExtension(filename);
                    var length = Math.Min(stem.Length, 255 - suffix.Length);
                    if (length > 0 && char.IsHighSurrogate(stem[length - 1])) length--;
                    filename = stem.Substring(0, length) + suffix;
                    mimeType = ProjectDocsAttachment.PngMime;
                }
                else base64 = await Task.Run(() => Convert.ToBase64String(bytes));

                failureKey = "ProjectDocsAttachmentRejected";
                await AttachProjectFileToComposerAsync(selection, generation, filename, mimeType, base64);
                Notify(HostText.Format("ProjectDocsAttachmentAdded", filename));
            }
            catch (ProjectDocsException error)
            {
                ShowProjectDocsError("ProjectDocsAttachTitle", error.PageCount.HasValue
                    ? HostText.Format(error.ResourceKey, error.PageCount.Value) : HostText.Get(error.ResourceKey));
            }
            catch { ShowProjectDocsError("ProjectDocsAttachTitle", HostText.Get(failureKey)); }
            finally { _projectDocsAttaching = false; }
        }

        private async Task VerifyProjectFileSelectionAsync(ChatSelection expected, long generation)
        {
            var current = await ReadChatSelectionAsync();
            if (_disposed || generation != _chatDocumentGeneration || current?.IsSelected != true || !current.presentationReady || !current.canAttachFile
                || current.sessionId != expected.sessionId || current.documentId != expected.documentId
                || current.epoch != expected.epoch || !SameDirectory(current.directory, expected.directory))
                throw new ProjectDocsException("ProjectDocsChatChanged");
        }

        private async Task AttachProjectFileToComposerAsync(ChatSelection selection, long generation, string filename, string mimeType, string base64)
        {
            await VerifyProjectFileSelectionAsync(selection, generation);
            var browser = _browser.CoreWebView2;
            if (browser == null || !Allowed(browser.Source)) throw new ProjectDocsException("ProjectDocsChatChanged");
            var serializer = new JavaScriptSerializer { MaxJsonLength = 6 * 1024 * 1024 + 4096 };
            var expected = serializer.Serialize(new { selection.documentId, selection.sessionId, selection.epoch, selection.directory });
            var payload = serializer.Serialize(new { filename, mimeType, base64 });
            var origin = serializer.Serialize(_origin.GetLeftPart(UriPartial.Authority));
            var request = serializer.Serialize(Guid.NewGuid().ToString("N"));
            const string slot = "window.__twinCatNativeFile";
            try
            {
                var started = await browser.ExecuteScriptAsync("(()=>{const expected=" + expected
                    + ",state=window.__twinCatChat?.state();if(location.origin!==" + origin
                    + "||!state?.presentationReady||!state.canAttachFile||!Object.keys(expected).every(key=>state[key]===expected[key]))return false;"
                    + "const request={id:" + request + ",result:'pending'};" + slot + "=request;"
                    + "Promise.resolve(window.__twinCatSource?.attachFile(expected.sessionId," + payload
                    + ")).then(ok=>request.result=ok===true?'attached':'rejected',()=>request.result='rejected');return true;})()");
                if (started != "true") throw new ProjectDocsException("ProjectDocsChatChanged");
                var deadline = DateTime.UtcNow.AddSeconds(3);
                while (!_disposed && generation == _chatDocumentGeneration && ReferenceEquals(browser, _browser.CoreWebView2)
                    && Allowed(browser.Source) && DateTime.UtcNow < deadline)
                {
                    var result = await browser.ExecuteScriptAsync(slot + "?.id===" + request + "?" + slot + ".result:null");
                    if (result == "\"attached\"") return;
                    if (result != "\"pending\"") break;
                    await Task.Delay(50);
                }
                await VerifyProjectFileSelectionAsync(selection, generation);
                throw new ProjectDocsException("ProjectDocsAttachmentRejected");
            }
            finally
            {
                if (!_disposed && generation == _chatDocumentGeneration && ReferenceEquals(browser, _browser.CoreWebView2) && Allowed(browser.Source))
                {
                    try { await browser.ExecuteScriptAsync("if(" + slot + "?.id===" + request + ")delete " + slot); }
                    catch { }
                }
            }
        }
    }
}
