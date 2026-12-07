using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Interop;
using Forms = System.Windows.Forms;

namespace TwinCatAssistant.Native
{
    internal sealed class ProjectDocsDialog : Window
    {
        private readonly List<string> _folders;
        private readonly string _solutionFolder;
        private readonly StackPanel _rows = new StackPanel();
        private readonly Button _addSolution;
        private readonly TextBlock _error = Label("");

        internal ProjectDocsDialog(ProjectDocsConfig config, string solutionFolder, Action<IEnumerable<string>, IEnumerable<string>> save)
        {
            Title = HostText.Get("ProjectDocsTitle");
            Width = 590;
            Height = 510;
            MinWidth = 390;
            MinHeight = 340;
            _folders = config.Folders.ToList();
            _solutionFolder = solutionFolder;

            var layout = new DockPanel { Margin = new Thickness(14) };
            Content = layout;
            var buttons = Buttons();
            DockPanel.SetDock(buttons, Dock.Bottom);
            layout.Children.Add(buttons);
            buttons.Children.Add(Command("ProjectDocsCancel", isCancel: true));
            var saveButton = Command("ProjectDocsSave", primary: true);
            buttons.Children.Add(saveButton);
            _error.SetResourceReference(TextBlock.ForegroundProperty, "Tc.Error");
            DockPanel.SetDock(_error, Dock.Bottom);
            layout.Children.Add(_error);

            var body = new StackPanel();
            layout.Children.Add(new ScrollViewer { Content = body, VerticalScrollBarVisibility = ScrollBarVisibility.Auto });
            body.Children.Add(Label(HostText.Get("ProjectDocsDescription")));
            var actions = new WrapPanel { Margin = new Thickness(0, 8, 0, 8) };
            body.Children.Add(actions);
            var add = Command("ProjectDocsAddFolder", primary: true);
            add.IsDefault = false;
            add.Click += (sender, args) => BrowseFolder();
            actions.Children.Add(add);
            _addSolution = Command("ProjectDocsAddSolution");
            _addSolution.Click += (sender, args) => AddFolder(_solutionFolder);
            actions.Children.Add(_addSolution);
            body.Children.Add(_rows);

            var exclusions = new TextBox { AcceptsReturn = true, MinHeight = 74, MaxHeight = 116,
                MaxLength = ProjectDocsConfigStore.ExclusionLimit * (ProjectDocsConfigStore.PatternLimit + 2),
                VerticalScrollBarVisibility = ScrollBarVisibility.Auto, TextWrapping = TextWrapping.Wrap,
                Text = string.Join(Environment.NewLine, config.Exclusions) };
            StyleInput(exclusions, "ProjectDocsExclude");
            var optional = new StackPanel();
            optional.Children.Add(Label(HostText.Get("ProjectDocsExcludeExamples")));
            optional.Children.Add(exclusions);
            optional.Children.Add(Label(HostText.Get("ProjectDocsProtection")));
            var expander = new Expander { Header = HostText.Get("ProjectDocsExclude"), Content = optional,
                IsExpanded = false, Margin = new Thickness(0, 12, 0, 0) };
            expander.SetResourceReference(ForegroundProperty, "Tc.Foreground");
            body.Children.Add(expander);
            saveButton.Click += (sender, args) =>
            {
                try
                {
                    save(_folders, ProjectDocsConfigStore.ParseExclusions(exclusions.Text));
                    DialogResult = true;
                }
                catch (ProjectDocsException error) { _error.Text = HostText.Get(error.ResourceKey); }
                catch { _error.Text = HostText.Get("ProjectDocsConfigError"); }
            };
            RefreshFolders();
        }

        private void BrowseFolder()
        {
            try
            {
                using (var dialog = new Forms.FolderBrowserDialog { Description = HostText.Get("ProjectDocsAddFolder"),
                    SelectedPath = _solutionFolder ?? "", ShowNewFolderButton = false })
                    if (dialog.ShowDialog(new DialogHandle(new WindowInteropHelper(this).Handle)) == Forms.DialogResult.OK)
                        AddFolder(dialog.SelectedPath);
            }
            catch { _error.Text = HostText.Get("ProjectDocsFolderError"); }
        }

        private void AddFolder(string path)
        {
            try
            {
                var canonical = ProjectDocsConfigStore.ValidateFolder(path);
                if (!_folders.Contains(canonical, StringComparer.OrdinalIgnoreCase))
                {
                    if (_folders.Count >= ProjectDocsConfigStore.FolderLimit) throw new ProjectDocsException("ProjectDocsFolderLimit");
                    _folders.Add(canonical);
                }
                _error.Text = "";
                RefreshFolders();
            }
            catch (ProjectDocsException error) { _error.Text = HostText.Get(error.ResourceKey); }
        }

        private void RefreshFolders()
        {
            _rows.Children.Clear();
            foreach (var folder in _folders)
            {
                var row = new DockPanel { Margin = new Thickness(0, 1, 0, 1) };
                var remove = Command("ProjectDocsRemove");
                AutomationProperties.SetName(remove, HostText.Format("ProjectDocsRemoveFolder", folder));
                remove.Click += (sender, args) =>
                {
                    _folders.Remove(folder);
                    _error.Text = "";
                    RefreshFolders();
                };
                DockPanel.SetDock(remove, Dock.Right);
                row.Children.Add(remove);
                var name = Label(folder);
                name.VerticalAlignment = VerticalAlignment.Center;
                row.Children.Add(name);
                _rows.Children.Add(row);
            }
            if (_folders.Count == 0) _rows.Children.Add(Label(HostText.Get("ProjectDocsOff")));
            _addSolution.Visibility = _solutionFolder != null && !_folders.Contains(_solutionFolder, StringComparer.OrdinalIgnoreCase)
                ? Visibility.Visible : Visibility.Collapsed;
        }

        internal static Window PdfPage(string filename, Action<int, int> select)
        {
            var dialog = new Window { Title = HostText.Get("ProjectDocsPdfTitle"), Width = 390,
                SizeToContent = SizeToContent.Height, ResizeMode = ResizeMode.NoResize };
            var panel = new StackPanel { Margin = new Thickness(14) };
            dialog.Content = panel;
            panel.Children.Add(Label(filename));
            panel.Children.Add(Label(HostText.Get("ProjectDocsPdfPage")));
            var page = new TextBox { Text = "1", MaxLength = 10, Width = 110, HorizontalAlignment = HorizontalAlignment.Left };
            StyleInput(page, "ProjectDocsPdfPage");
            panel.Children.Add(page);
            dialog.Loaded += (sender, args) => { page.Focus(); page.SelectAll(); };
            panel.Children.Add(Label(HostText.Get("ProjectDocsPdfResolution")));
            var size = new ComboBox { Margin = new Thickness(0, 0, 0, 6) };
            AutomationProperties.SetName(size, HostText.Get("ProjectDocsPdfResolution"));
            size.Items.Add(HostText.Get("ProjectDocsPdfStandard"));
            size.Items.Add(HostText.Get("ProjectDocsPdfCompact"));
            size.SelectedIndex = 0;
            panel.Children.Add(size);
            var error = Label("");
            error.SetResourceReference(TextBlock.ForegroundProperty, "Tc.Error");
            panel.Children.Add(error);
            var buttons = Buttons();
            buttons.Children.Add(Command("ProjectDocsCancel", isCancel: true));
            var attach = Command("ProjectDocsAttachPage", primary: true);
            buttons.Children.Add(attach);
            panel.Children.Add(buttons);
            attach.Click += (sender, args) =>
            {
                if (!int.TryParse(page.Text.Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out var number) || number < 1)
                {
                    error.Text = HostText.Get("ProjectDocsPdfInvalidPage");
                    return;
                }
                select(number, size.SelectedIndex == 1 ? ProjectDocsAttachment.CompactDimension : ProjectDocsAttachment.StandardDimension);
                dialog.DialogResult = true;
            };
            return dialog;
        }

        internal static Window Message(string title, string message)
        {
            var dialog = new Window { Title = title, Width = 400, SizeToContent = SizeToContent.Height, ResizeMode = ResizeMode.NoResize };
            var panel = new StackPanel { Margin = new Thickness(14) };
            panel.Children.Add(Label(message));
            var buttons = Buttons();
            var close = Command("ProjectDocsClose", primary: true, isCancel: true);
            close.Click += (sender, args) => dialog.DialogResult = false;
            buttons.Children.Add(close);
            panel.Children.Add(buttons);
            dialog.Content = panel;
            return dialog;
        }

        private static TextBlock Label(string text) => new TextBlock { Text = text, TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(0, 4, 0, 4) };

        private static StackPanel Buttons() => new StackPanel { Orientation = Orientation.Horizontal,
            HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 8, 0, 0) };

        private static Button Command(string key, bool primary = false, bool isCancel = false)
        {
            var button = new Button { Content = HostText.Get(key), Margin = new Thickness(3), IsDefault = primary, IsCancel = isCancel };
            button.SetResourceReference(StyleProperty, primary ? "Tc.PrimaryButton" : "Tc.SecondaryButton");
            return button;
        }

        private static void StyleInput(TextBox input, string label)
        {
            AutomationProperties.SetName(input, HostText.Get(label));
            input.SetResourceReference(BackgroundProperty, "Tc.Surface");
            input.SetResourceReference(ForegroundProperty, "Tc.Foreground");
            input.SetResourceReference(BorderBrushProperty, "Tc.Border");
        }

        internal sealed class DialogHandle : Forms.IWin32Window
        {
            public IntPtr Handle { get; }
            internal DialogHandle(IntPtr handle) { Handle = handle; }
        }
    }
}
