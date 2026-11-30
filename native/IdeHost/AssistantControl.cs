using System;
using Process = System.Diagnostics.Process;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Documents;
using System.Windows.Media;
using System.Windows.Media.Effects;
using System.Windows.Shapes;
using Path = System.IO.Path;
using ShapePath = System.Windows.Shapes.Path;
using System.Windows.Threading;
using EnvDTE;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Shell.Interop;
using Microsoft.VisualStudio.PlatformUI;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace TwinCatAssistant.Native
{
    // OpenChamber owns chat/auth/session/model behavior. Native source enters
    // the composer only through an explicit, exact-session attachment action.
    // No generic COM bridge or model credential handler is exposed.
    public sealed partial class AssistantControl : UserControl, IDisposable
    {
        // Context bar: one row in OpenChamber's palette above the embedded chat.
        private readonly ResourceDictionary _theme = AssistantTheme.CreateResources();
        private string _themeKey;
        private readonly Border _strip = new Border { BorderThickness = new Thickness(0, 0, 0, 1), Padding = new Thickness(8, 6, 8, 6) };
        private readonly Button _pouButton = new Button { HorizontalAlignment = HorizontalAlignment.Left, HorizontalContentAlignment = HorizontalAlignment.Left, Padding = new Thickness(6, 3, 6, 3) };
        private readonly Border _kindBadge = new Border { CornerRadius = new CornerRadius(4), Padding = new Thickness(4, 1, 4, 1), VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 7, 0) };
        private readonly TextBlock _kindText = new TextBlock { FontSize = 9.5, FontWeight = FontWeights.Bold, Foreground = Brushes.White };
        private readonly TextBlock _objectName = new TextBlock { FontSize = 13.5, FontWeight = FontWeights.SemiBold, TextTrimming = TextTrimming.CharacterEllipsis, VerticalAlignment = VerticalAlignment.Center };
        private readonly ShapePath _chevron = Icon("chevron", 14);
        private readonly TextBlock _scope = new TextBlock { FontSize = 12, Margin = new Thickness(7, 0, 0, 0), TextTrimming = TextTrimming.CharacterEllipsis, VerticalAlignment = VerticalAlignment.Center };
        private readonly Border _statusChip = new Border { CornerRadius = new CornerRadius(10), Padding = new Thickness(8, 2, 9, 2), Margin = new Thickness(6, 0, 6, 0), VerticalAlignment = VerticalAlignment.Center };
        private readonly Ellipse _statusDot = new Ellipse { Width = 7, Height = 7, Margin = new Thickness(0, 0, 5, 0), VerticalAlignment = VerticalAlignment.Center };
        private readonly TextBlock _statusText = new TextBlock { FontSize = 11.5, VerticalAlignment = VerticalAlignment.Center };
        private Button _historyButton, _newChatButton, _attachPouButton, _moreButton;
        private readonly ShapePath _attachIcon = new ShapePath { Width = 16, Height = 16, StrokeThickness = 1.6, StrokeStartLineCap = PenLineCap.Round, StrokeEndLineCap = PenLineCap.Round, StrokeLineJoin = PenLineJoin.Round, Margin = new Thickness(0, 0, 6, 0) };
        private readonly TextBlock _attachLabel = new TextBlock { FontSize = 12.5, VerticalAlignment = VerticalAlignment.Center };
        // Every label the attach button shows (see RenderChatBinding). Hidden
        // copies reserve the widest one, so a state change neither resizes the
        // button nor moves the history, new-chat and overflow buttons.
        private static readonly string[] AttachLabels = { HostText.Get("H000"), HostText.Get("H001"), HostText.Get("H002"), HostText.Get("H003"), HostText.Get("H004") };
        private readonly Grid _attachLabelSizers = new Grid { IsHitTestVisible = false };
        // Banner: at most one actionable message, only when something needs attention.
        private readonly Border _banner = new Border { BorderThickness = new Thickness(0, 0, 0, 1), Padding = new Thickness(12, 7, 8, 7), Visibility = Visibility.Collapsed };
        private readonly TextBlock _bannerText = new TextBlock { TextWrapping = TextWrapping.Wrap, FontSize = 12.5, VerticalAlignment = VerticalAlignment.Center };
        private readonly Button _bannerAction = new Button { Margin = new Thickness(10, 0, 0, 0) };
        private Action _bannerCommand;
        private Button _bannerDismiss;
        private DateTime _previewClosedAt, _menuClosedAt;
        // Popups stay anchored to the context bar and close on browser focus.
        private readonly Popup _previewPopup = new Popup { Placement = PlacementMode.Bottom, StaysOpen = false, AllowsTransparency = true, VerticalOffset = 4 };
        private readonly TextBlock _previewTitle = new TextBlock { FontWeight = FontWeights.SemiBold, FontSize = 12.5 };
        private readonly TextBlock _sourceNotice = new TextBlock { FontSize = 11, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 2, 0, 0) };
        private readonly TextBox _source = new TextBox { IsReadOnly = true, AcceptsReturn = true, TextWrapping = TextWrapping.NoWrap, BorderThickness = new Thickness(0),
            FontFamily = new FontFamily("Consolas, Courier New"), FontSize = 12, MaxHeight = 300, Padding = new Thickness(10, 8, 10, 8),
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalScrollBarVisibility = ScrollBarVisibility.Auto, Visibility = Visibility.Collapsed };
        private readonly Popup _menuPopup = new Popup { Placement = PlacementMode.Bottom, StaysOpen = false, AllowsTransparency = true, VerticalOffset = 4 };
        private readonly StackPanel _menuItems = new StackPanel { Margin = new Thickness(5) };
        // Diagnostics: shown only on request from the menu.
        private readonly Border _diagnostics = new Border { BorderThickness = new Thickness(0, 0, 0, 1), Padding = new Thickness(12, 8, 12, 10), Visibility = Visibility.Collapsed };
        private readonly TextBlock _chatStatus = new TextBlock { Text = HostText.Get("H005"), TextWrapping = TextWrapping.Wrap };
        private readonly ChatConnectionState _chatConnection = new ChatConnectionState();
        private NativeChatCredentials _chatCredentials;
        private NativeChatPreferences _chatPreferences;
        private readonly DispatcherTimer _chatHealth;
        private NativeChatSession _chatSession;
        private bool _checkingChatHealth, _setupMissing;
        private int _chatHealthFailures;
        private long _navigationGeneration;
        private readonly TextBlock _diagnosticStatus = new TextBlock { TextWrapping = TextWrapping.Wrap };
        private readonly TextBlock _inventoryStatus = new TextBlock { Text = HostText.Get("H006"), TextWrapping = TextWrapping.Wrap };
        private readonly TextBox _port = new TextBox { Text = "3123", Width = 70, Margin = new Thickness(4), VerticalContentAlignment = VerticalAlignment.Center };
        private readonly ComboBox _targets = new ComboBox { MinWidth = 180, Margin = new Thickness(4), DisplayMemberPath = "Name" };
        // Participate in WPF composition so IDE auto-hide panes can cover chat.
        // The windowed WebView2 HwndHost draws above overlapping WPF panels.
        private WebView2CompositionControl _browser = new WebView2CompositionControl();
        private bool _browserNeedsReset;
        private readonly StackPanel _toolbar = new StackPanel();
        // Chat area: the chat bar column (docked) beside the conversation, or
        // the bar above a scrim (overlay). Plain WPF composition, no popup.
        private readonly Grid _chatArea = new Grid();
        private readonly ColumnDefinition _sidebarColumn = new ColumnDefinition { Width = new GridLength(0) };
        private readonly Border _sidebarHost = new Border { Visibility = Visibility.Collapsed };
        private readonly Border _sidebarScrim = new Border { Visibility = Visibility.Collapsed, Background = FrozenScrim() };
        private readonly DropShadowEffect _sidebarShadow = new DropShadowEffect { BlurRadius = 18, ShadowDepth = 3, Direction = 0, Opacity = 0.22 };
        private readonly TextBox _diagnosticSource = new TextBox { IsReadOnly = true, AcceptsReturn = true,
            FontFamily = new FontFamily("Consolas, Courier New"), MaxHeight = 180, Visibility = Visibility.Collapsed,
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalScrollBarVisibility = ScrollBarVisibility.Auto };
        private NativeProjectReader _reader;
        private ActiveEditorTracker _tracker;
        private DTE _boundDte;
        private Uri _origin;
        private bool _connecting, _disposed;
        // An editor switch or edit first invalidates the context and reads the
        // new POU a moment later. The bar keeps showing the previous POU for
        // that gap instead of flashing an empty state. The logical context is
        // cleared at once, so nothing stale can be attached meanwhile.
        private readonly DispatcherTimer _viewHold = new DispatcherTimer(DispatcherPriority.Background) { Interval = TimeSpan.FromMilliseconds(1500) };
        private bool _holdingView, _showingPou;
        private string _heldReason;
        private Events _events;
        private SolutionEvents _solutionEvents;

        public AssistantControl() : this(null) { }

        internal AssistantControl(string credentialDirectory)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            _chatCredentials = new NativeChatCredentials(credentialDirectory);
            _chatPreferences = NativeChatPreferences.Load(credentialDirectory);
            InitializeLanguage();
            Resources = _theme;
            ApplyTheme(AssistantTheme.IsDark(TryFindResource(EnvironmentColors.ToolWindowBackgroundBrushKey) as Brush) ? AssistantTheme.Dark : AssistantTheme.Light);
            SetResourceReference(BackgroundProperty, "Tc.Background");
            SetResourceReference(ForegroundProperty, "Tc.Foreground");
            var dock = new DockPanel();
            BuildStrip();
            BuildBanner();
            BuildKnowledge();
            BuildDiagnostics();
            _toolbar.Children.Add(_strip);
            _toolbar.Children.Add(_banner);
            _toolbar.Children.Add(_knowledgePanel);
            _toolbar.Children.Add(_diagnostics);
            BuildEngineeringPanel();
            DockPanel.SetDock(_toolbar, Dock.Top);
            dock.Children.Add(_toolbar);
            _chatArea.ColumnDefinitions.Add(_sidebarColumn);
            _chatArea.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            var splash = BuildSplash();
            Grid.SetColumnSpan(splash, 2);
            _chatArea.Children.Add(splash);
            Grid.SetColumn(_browser, 1);
            _chatArea.Children.Add(_browser);
            Grid.SetColumnSpan(_sidebarScrim, 2);
            _chatArea.Children.Add(_sidebarScrim);
            _chatArea.Children.Add(_sidebarHost);
            dock.Children.Add(_chatArea);
            Content = dock;
            _browser.GotFocus += OnBrowserGotFocus;
            SizeChanged += OnSidebarSizeChanged;
            PreviewMouseDown += OnSidebarOutsideMouseDown;
            _chatHealth = new DispatcherTimer(DispatcherPriority.Background) { Interval = TimeSpan.FromSeconds(3) };
            _chatHealth.Tick += CheckChatHealth;
            _viewHold.Tick += (sender, args) => { _viewHold.Stop(); if (_holdingView) { _holdingView = false; RenderContext(_chatActive, _heldReason); } };
            InitializeChatIntegration(credentialDirectory);
            RenderContext(null, null);
            ApplyLanguageBindings();
        }

        private void BuildStrip()
        {
            _strip.SetResourceReference(Border.BackgroundProperty, "Tc.Background");
            _strip.SetResourceReference(Border.BorderBrushProperty, "Tc.Border");
            _kindBadge.SetResourceReference(Border.BackgroundProperty, "Tc.PouBadge");
            _kindBadge.Child = _kindText;
            _objectName.SetResourceReference(TextBlock.ForegroundProperty, "Tc.Foreground");
            _scope.SetResourceReference(TextBlock.ForegroundProperty, "Tc.Muted");
            var chevron = _chevron;
            chevron.Margin = new Thickness(4, 1, 0, 0);
            chevron.SetResourceReference(Shape.StrokeProperty, "Tc.Muted");
            var identity = new DockPanel { LastChildFill = true };
            DockPanel.SetDock(_kindBadge, Dock.Left); DockPanel.SetDock(chevron, Dock.Right); DockPanel.SetDock(_objectName, Dock.Left);
            identity.Children.Add(_kindBadge); identity.Children.Add(chevron); identity.Children.Add(_objectName); identity.Children.Add(_scope);
            _pouButton.Content = identity;
            _pouButton.SetResourceReference(StyleProperty, "Tc.Button");
            _pouButton.Click += (sender, args) => {
                DismissProjectChatOverlay();
                _menuPopup.IsOpen = false;
                if (!JustClosed(_previewClosedAt)) _previewPopup.IsOpen = !_previewPopup.IsOpen && _chatActive != null;
            };
            _previewPopup.Closed += (sender, args) => _previewClosedAt = DateTime.UtcNow;
            _menuPopup.Closed += (sender, args) => _menuClosedAt = DateTime.UtcNow;
            _statusChip.Child = new StackPanel { Orientation = Orientation.Horizontal, Children = { _statusDot, _statusText } };
            _historyButton = IconButton("history", HostText.Get("H008"), OpenHistoryAsync);
            _newChatButton = IconButton("plus", HostText.Get("H009"), NewProjectChatAsync);
            _attachPouButton = AsyncButton(null, AttachClickAsync);
            _attachPouButton.SetResourceReference(StyleProperty, "Tc.PrimaryButton");
            foreach (var label in AttachLabels)
                _attachLabelSizers.Children.Add(new TextBlock { Text = label, FontSize = _attachLabel.FontSize, Visibility = Visibility.Hidden,
                    Margin = new Thickness(_attachIcon.Width + 6, 0, 0, 0), VerticalAlignment = VerticalAlignment.Center });
            _attachPouButton.Content = new Grid { Children = { _attachLabelSizers,
                new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Center, Children = { _attachIcon, _attachLabel } } } };
            _attachPouButton.SetBinding(System.Windows.Automation.AutomationProperties.NameProperty, new System.Windows.Data.Binding("Text") { Source = _attachLabel });
            _attachIcon.SetBinding(Shape.StrokeProperty, new System.Windows.Data.Binding("Foreground") { Source = _attachPouButton });
            _attachLabel.SetBinding(TextBlock.ForegroundProperty, new System.Windows.Data.Binding("Foreground") { Source = _attachPouButton });
            _attachPouButton.Margin = new Thickness(6, 0, 2, 0);
            _moreButton = IconButton("more", HostText.Get("H012"), async () => {
                await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
                ToggleMenu();
            });
            var separator = new Border { Width = 1, Height = 18, Margin = new Thickness(4, 0, 2, 0), VerticalAlignment = VerticalAlignment.Center };
            separator.SetResourceReference(Border.BackgroundProperty, "Tc.Border");
            var row = new Grid();
            foreach (var width in new[] { new GridLength(1, GridUnitType.Star), GridLength.Auto, GridLength.Auto, GridLength.Auto, GridLength.Auto, GridLength.Auto, GridLength.Auto })
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = width });
            var column = 0;
            // Auto column first: the chip keeps its width and the POU button
            // trims (project name before object name) on narrow tool windows.
            var left = new Grid();
            left.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            left.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            left.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(0.0001, GridUnitType.Star) });
            Grid.SetColumn(_statusChip, 1);
            left.Children.Add(_pouButton); left.Children.Add(_statusChip);
            foreach (UIElement element in new UIElement[] { left, _historyButton, _newChatButton, separator, _attachPouButton, _moreButton, _menuPopup })
            { Grid.SetColumn(element, Math.Min(column++, 6)); row.Children.Add(element); }
            row.Children.Add(_previewPopup);
            _strip.Child = row;
            _strip.SizeChanged += (sender, args) => FitStrip(args.NewSize.Width);
            BuildPreview();
            BuildMenu();
        }

        private void BuildPreview()
        {
            _previewPopup.PlacementTarget = _pouButton;
            _previewTitle.SetResourceReference(TextBlock.ForegroundProperty, "Tc.Foreground");
            _sourceNotice.SetResourceReference(TextBlock.ForegroundProperty, "Tc.Muted");
            _source.SetResourceReference(TextBox.BackgroundProperty, "Tc.Background");
            _source.SetResourceReference(TextBox.ForegroundProperty, "Tc.Foreground");
            var header = new Border { Padding = new Thickness(12, 8, 12, 8), BorderThickness = new Thickness(0, 0, 0, 1),
                Child = new StackPanel { Children = { _previewTitle, _sourceNotice } } };
            header.SetResourceReference(Border.BackgroundProperty, "Tc.Surface");
            header.SetResourceReference(Border.BorderBrushProperty, "Tc.Border");
            _previewPopup.Child = PopupFrame(new DockPanel { LastChildFill = true, Children = { Docked(header, Dock.Top), _source } }, 480);
        }

        private void BuildMenu()
        {
            _menuPopup.PlacementTarget = _moreButton;
            _menuPopup.Placement = PlacementMode.Bottom;
            // Right-align the frame (inside its 8 px shadow margin) with the 28 px button.
            _menuPopup.HorizontalOffset = 28 - 8 - 290;
            _menuPopup.Child = PopupFrame(_menuItems, 290);
        }

        private void BuildBanner()
        {
            _bannerText.SetResourceReference(TextBlock.ForegroundProperty, "Tc.Foreground");
            _bannerAction.SetResourceReference(StyleProperty, "Tc.SecondaryButton");
            _bannerAction.Click += (sender, args) => _bannerCommand?.Invoke();
            _bannerDismiss = IconButton("close", HostText.Get("H013"), async () => {
                await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
                DismissNotice();
            });
            _bannerDismiss.Margin = new Thickness(4, 0, 0, 0);
            var row = new DockPanel { LastChildFill = true };
            DockPanel.SetDock(_bannerDismiss, Dock.Right); DockPanel.SetDock(_bannerAction, Dock.Right);
            row.Children.Add(_bannerDismiss); row.Children.Add(_bannerAction); row.Children.Add(_bannerText);
            _banner.Child = row;
            _banner.SetResourceReference(Border.BorderBrushProperty, "Tc.Border");
        }

        // Narrow tool windows keep the POU name readable: the attach label and
        // then the chip text collapse to icons with tooltips.
        private void FitStrip(double width)
        {
            _attachLabel.Visibility = width < 460 ? Visibility.Collapsed : Visibility.Visible;
            _attachLabelSizers.Visibility = _attachLabel.Visibility;
            _attachIcon.Margin = width < 460 ? new Thickness(0) : new Thickness(0, 0, 6, 0);
            _statusText.Visibility = width < 380 ? Visibility.Collapsed : Visibility.Visible;
            _statusDot.Margin = width < 380 ? new Thickness(0) : new Thickness(0, 0, 5, 0);
            _statusChip.Padding = width < 380 ? new Thickness(6) : new Thickness(8, 2, 9, 2);
        }

        // A click on the toggle button first closes a StaysOpen=false popup;
        // without this guard the same click would reopen it.
        private static bool JustClosed(DateTime closedAt) { return (DateTime.UtcNow - closedAt).TotalMilliseconds < 300; }

        private static UIElement Docked(UIElement element, Dock dock) { DockPanel.SetDock(element, dock); return element; }

        private static Brush FrozenScrim() { var brush = new SolidColorBrush(Color.FromArgb(0x47, 0, 0, 0)); brush.Freeze(); return brush; }

        // The narrow overlay gives way to the conversation; the docked bar stays.
        private void OnBrowserGotFocus(object sender, RoutedEventArgs args)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            _menuPopup.IsOpen = false; _previewPopup.IsOpen = false;
            DismissProjectChatOverlay();
        }

        private Border PopupFrame(UIElement content, double width)
        {
            var frame = new Border { CornerRadius = new CornerRadius(10), BorderThickness = new Thickness(1), Width = width, Margin = new Thickness(8, 2, 8, 12),
                Effect = new DropShadowEffect { BlurRadius = 18, ShadowDepth = 4, Opacity = 0.16, Direction = 270 }, Child = content };
            frame.SetResourceReference(Border.BackgroundProperty, "Tc.Background");
            frame.SetResourceReference(Border.BorderBrushProperty, "Tc.Border");
            frame.SetResourceReference(TextElement.ForegroundProperty, "Tc.Foreground");
            return frame;
        }

        private static ShapePath Icon(string name, double size = 16)
        {
            return new ShapePath { Data = AssistantTheme.Icon(name), Width = size, Height = size, Stretch = Stretch.None, StrokeThickness = name == "more" ? 2.4 : 1.6,
                StrokeStartLineCap = PenLineCap.Round, StrokeEndLineCap = PenLineCap.Round, StrokeLineJoin = PenLineJoin.Round,
                VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Center };
        }

        private Button IconButton(string icon, string tooltip, Func<System.Threading.Tasks.Task> action)
        {
            var button = AsyncButton(null, action);
            button.SetResourceReference(StyleProperty, "Tc.IconButton");
            var path = Icon(icon);
            path.SetBinding(Shape.StrokeProperty, new System.Windows.Data.Binding("Foreground") { Source = button });
            button.Content = path;
            button.Margin = new Thickness(1, 0, 1, 0);
            button.ToolTip = tooltip;
            System.Windows.Automation.AutomationProperties.SetName(button, tooltip);
            return button;
        }

        private static Button Secondary(Button button) { button.SetResourceReference(StyleProperty, "Tc.SecondaryButton"); button.Margin = new Thickness(4); return button; }

        private static Button Button(string label, Action action)
        {
            var button = new Button { Content = label, Margin = new Thickness(4) };
            button.Click += (sender, args) => action();
            return button;
        }

        private static Button AsyncButton(string label, Func<System.Threading.Tasks.Task> action)
        {
            var button = new Button { Content = label, Margin = new Thickness(4) };
#pragma warning disable VSTHRD100 // This local function is a WPF event handler, with a catch-all boundary.
            async void OnClick(object sender, RoutedEventArgs args)
            {
                // WPF event handler: exceptions are caught before crossing the IDE boundary.
                try { await action(); } catch { /* Never leak into the IDE. */ }
            }
#pragma warning restore VSTHRD100
            button.Click += OnClick;
            return button;
        }

        // Follow the live OpenChamber palette (light or dark) once the adapter reports it.
        private void ApplyTheme(ChatTheme theme)
        {
            var key = AssistantTheme.Key(theme);
            if (key == null || key == _themeKey) return;
            if (AssistantTheme.Apply(_theme, theme)) _themeKey = key;
        }

        public void Bind(DTE dte, IVsMonitorSelection selection, IVsRunningDocumentTable rdt, Func<string, bool?> dirty, Func<Type, object> getService = null)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            if (_disposed) return;
            if (dte == null)
            {
                BindEngineering(null, null, null, null);
                _tracker?.Dispose();
                _tracker = null;
                _reader?.Invalidate();
                _reader = null;
                _boundDte = null;
                _chatSnapshotReader = null;
                _chatProjectReader = null;
                RenderProjectContext(null, null);
                RenderContext(null, HostText.Get("H014"));
                return;
            }
            if (_boundDte == dte && _tracker != null) return;
            BindEngineering(dirty, rdt, selection, getService);
            _tracker?.Dispose();
            _tracker = null;
            _boundDte = dte;
            if (_solutionEvents != null) { _solutionEvents.Opened -= Invalidate; _solutionEvents.AfterClosing -= Invalidate; }
            _events = dte.Events; // retain event source COM wrappers
            _solutionEvents = _events.SolutionEvents;
            _solutionEvents.Opened += Invalidate;
            _solutionEvents.AfterClosing += Invalidate;
            _reader = new NativeProjectReader(dte, Process.GetCurrentProcess().Id, dirty);
            try { _tracker = new ActiveEditorTracker(dte, selection, rdt, dirty, RenderContext, RenderProjectContext); }
            catch { RenderContext(null, HostText.Get("H015")); }
            _chatSnapshotReader = () => _tracker?.ReadForChat();
            _chatProjectReader = () => _tracker?.ReadProjectForChat();
        }

        private void RenderContext(ActiveEditorSnapshot snapshot, string reason)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            try
            {
                _chatActive = snapshot;
                if (snapshot?.Identity != null)
                {
                    var project = snapshot.Identity.ProjectIdentity.WithKnownTwinCatProject(_chatProject);
                    CloseProjectChatsOnChange(project);
                    _chatProject = project;
                }

                if (_disposed)
                    return;
                if (snapshot == null && _showingPou && ActiveEditorTracker.IsTransient(reason))
                {
                    _heldReason = reason;
                    if (!_holdingView)
                    {
                        _holdingView = true;
                        _viewHold.Start();
                    }

                    return;
                }

                _holdingView = false;
                _viewHold.Stop();
                _showingPou = snapshot != null;
                var view = ActiveEditorPresentation.From(snapshot, reason);
                var title = snapshot == null ? (_chatProject == null ? HostText.Get("H016") : Path.GetFileNameWithoutExtension(_chatProject.ProjectFile)) : view.Title;
                if (_objectName.Text != title)
                    _objectName.Text = title;
                var scope = snapshot == null || _chatProject == null ? "" : Path.GetFileNameWithoutExtension(_chatProject.ProjectFile);
                if (_scope.Text != scope)
                    _scope.Text = scope;
                _kindText.Text = snapshot == null ? "" : ActiveEditorPresentation.BadgeKind(snapshot);
                _kindBadge.Visibility = snapshot == null ? Visibility.Collapsed : Visibility.Visible;
                _chevron.Visibility = snapshot == null ? Visibility.Collapsed : Visibility.Visible;
                _previewTitle.Text = snapshot == null ? "" : view.Title + " · " + scope;
                var notice = snapshot == null ? HostText.DisplayStatus(view.Detail) : HostText.Get("H017");
                if (_sourceNotice.Text != notice)
                    _sourceNotice.Text = notice;
                _sourceNotice.ToolTip = HostText.DisplayStatus(view.Detail);
                if (_source.Text != view.Source)
                    _source.Text = view.Source;
                _source.Visibility = snapshot == null ? Visibility.Collapsed : Visibility.Visible;
                if (snapshot == null)
                    _previewPopup.IsOpen = false;
                _pouButton.ToolTip = snapshot == null ? (object)(HostText.DisplayStatus(reason) ?? HostText.Get("H018")) : HostText.Format("H019", new object[] { Environment.NewLine, snapshot.Identity.IdeProcessId, Environment.NewLine, snapshot.Identity.SolutionFile, Environment.NewLine, snapshot.Identity.ProjectFile, Environment.NewLine, snapshot.Identity.TreePath });
                RenderChatBinding();
                KickAutomation();
            }
            finally
            {
                ApplyLanguageBindings();
            }
        }

        private void RenderProjectContext(NativeProjectIdentity project, string reason)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            var transient = project == null && ActiveEditorTracker.IsTransient(reason);
            RenderEngineeringProject(project, transient);
            CloseProjectChatsOnChange(project, transient);
            _chatProject = project;
            if (_disposed || _holdingView) return;
            if (_chatActive != null && !_chatActive.Identity.ProjectIdentity.Equals(project))
            { RenderContext(null, reason); return; }
            var scope = project == null || _chatActive == null ? "" : Path.GetFileNameWithoutExtension(project.ProjectFile);
            if (_scope.Text != scope) _scope.Text = scope;
            if (_chatActive == null) _objectName.Text = project == null ? HostText.Get("H016") : Path.GetFileNameWithoutExtension(project.ProjectFile);
            RenderChatBinding();
            KickAutomation();
        }

        private void Invalidate()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            DisposeEngineering();
            _reader?.Invalidate();
            _targets.ItemsSource = null;
            _diagnosticSource.Clear();
            _diagnosticSource.Visibility = Visibility.Collapsed;
            _inventoryStatus.Text = HostText.Get("H006");
            _diagnosticStatus.Text = "";
        }

        private void Refresh()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            Invalidate();
            try
            {
                if (_reader == null) return;
                var context = _reader.GetContext();
                _targets.ItemsSource = context.Targets;
                _inventoryStatus.Text = HostText.Format("H020", new object[] { context.IdeProcessId, context.Targets.Count, string.Join(" ", context.Warnings) });
                _diagnosticStatus.Text = _tracker == null ? HostText.Get("H021")
                    : HostText.Format("H022", new object[] { _tracker.LastReadMilliseconds.ToString("F1"), _tracker.MaxReadMilliseconds.ToString("F1") });
            }
            catch { _diagnosticStatus.Text = HostText.Get("H023"); }
        }

        private void Read()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            _diagnosticSource.Clear();
            try
            {
                var target = _targets.SelectedItem as NativeTarget;
                if (target == null || _reader == null) return;
                var read = _reader.ReadTarget(target.Id);
                _diagnosticStatus.Text = HostText.Format("H024", new object[] { read.Dirty.State, read.Dirty.Reason });
                _diagnosticSource.Text = read.Declaration + Environment.NewLine + read.Implementation;
                _diagnosticSource.Visibility = Visibility.Visible;
            }
            catch { _diagnosticStatus.Text = HostText.Get("H025"); }
        }

        private async System.Threading.Tasks.Task ConnectAsync()
        {
            if (_connecting || _disposed) return;
            int port;
            if (!int.TryParse(_port.Text, out port) || port < 1024 || port > 65535)
            {
                _chatStatus.Text = HostText.Get("H026");
                _diagnostics.Visibility = Visibility.Visible;
                ShowAdvancedDiagnostics(true);
                RenderDiagnostics();
                return;
            }
            _connecting = true;
            _chatHealthFailures = 0;
            _setupMissing = false;
            ResetLoading();
            _chatAdapterReady = false; _chatSelection = null; _chatBinding = null;
            var generation = _chatConnection.Begin();
            ShowChatStatus();
            try
            {
                NativeChatConfiguration config;
                try { config = await GetChatConfigurationAsync(true); }
                catch
                {
                    if (_disposed || generation != _chatConnection.Generation) return;
                    _setupMissing = true;
                    _diagnosticStatus.Text = HostText.Format("H027", new object[] { NativeChatConfiguration.ConfigurationPath });
                    _chatConnection.Fail(generation, HostText.Get("H028"));
                    ShowChatStatus();
                    return;
                }
                if (_disposed || generation != _chatConnection.Generation) return;
                var origin = new Uri("http://127.0.0.1:" + port + "/");
                if (_chatSession != null && (_chatSession.Port != port || !_chatSession.IsRunning))
                {
                    await _chatSession.StopAsync();
                    _chatSession = null;
                }
                if (_disposed) return;
                if (!await NativeChatSession.IsProtectedServiceReadyAsync(port))
                {
                    if (_disposed) return;
                    if (_chatSession != null)
                    {
                        await _chatSession.StopAsync();
                        _chatSession = null;
                    }
                    if (_disposed) return;
                    _chatCredentials.EnsureGenerated();
                    _chatStatus.Text = HostText.Get("H029");
                    var session = new NativeChatSession();
                    _chatSession = session;
                    session.Stopped += () => OnChatServiceStopped(session);
                    await session.StartAsync(config, port, _chatCredentials.Load());
                    if (_disposed) { session.Dispose(); return; }
                }
                _chatConnection.Loading(generation);
                ShowChatStatus();
                if (_browserNeedsReset)
                {
                    var oldBrowser = _browser;
                    var grid = (Grid)oldBrowser.Parent;
                    var index = grid.Children.IndexOf(oldBrowser);
                    oldBrowser.GotFocus -= OnBrowserGotFocus;
                    _browser = new WebView2CompositionControl();
                    _browser.GotFocus += OnBrowserGotFocus;
                    grid.Children.Remove(oldBrowser);
                    oldBrowser.Dispose();
                    Grid.SetColumn(_browser, 1);
                    grid.Children.Insert(Math.Max(0, index), _browser);
                    _browserNeedsReset = false;
                }
                // Hidden, not collapsed: retain layout and initialization
                // while the loading screen stays visible.
                _browser.Visibility = Visibility.Visible;
                _browser.IsHitTestVisible = false;
                _browser.Focusable = false;
                if (_browser.CoreWebView2 == null)
                {
                    var profile = _chatBrowserProfile ?? NativeChatConfiguration.WebViewUserDataFolder;
                    var environment = await CoreWebView2Environment.CreateAsync(null, profile);
                    if (NativeChatConfiguration.TestProfilePath() != null
                        && !string.Equals(Path.GetFullPath(environment.UserDataFolder), Path.GetFullPath(profile), StringComparison.OrdinalIgnoreCase))
                        throw new InvalidOperationException("WebView2 did not select the private host test folder.");
                    if (_disposed) return;
                    await _browser.EnsureCoreWebView2Async(environment);
                    if (_disposed) return;
                    _browser.CoreWebView2.Settings.AreHostObjectsAllowed = false;
                    _browser.CoreWebView2.Settings.IsWebMessageEnabled = false;
                    _browser.CoreWebView2.Settings.AreDevToolsEnabled = false;
                    _browser.CoreWebView2.Settings.AreDefaultContextMenusEnabled = false;
                    _browser.CoreWebView2.NavigationStarting += OnChatNavigationStarting;
                    _browser.CoreWebView2.NavigationCompleted += OnChatNavigationCompleted;
                    _browser.CoreWebView2.ProcessFailed += (sender, args) => {
                        ThreadHelper.ThrowIfNotOnUIThread();
                        if (_disposed || !ReferenceEquals(sender, _browser.CoreWebView2)) return;
                        _browserNeedsReset = true;
                        _chatConnection.Fail(_chatConnection.Generation, HostText.Get("H031"));
                        ShowChatStatus();
                    };
                    _browser.CoreWebView2.FrameNavigationStarting += (sender, args) => { if (!Allowed(args.Uri)) args.Cancel = true; };
                    _browser.CoreWebView2.NewWindowRequested += (sender, args) => { args.Handled = true; };
                    _browser.CoreWebView2.PermissionRequested += (sender, args) => { args.State = CoreWebView2PermissionState.Deny; };
                    _browser.CoreWebView2.DownloadStarting += (sender, args) => { args.Cancel = true; };
                    _browser.CoreWebView2.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
                    _browser.CoreWebView2.WebResourceRequested += (sender, args) => {
                        if (!AllowedResource(args.Request.Uri)) args.Response = environment.CreateWebResourceResponse(null, 403, "Blocked external request", "");
                        else if (ChatContextPolicy.BlocksMutatingFeature(args.Request.Method, new Uri(args.Request.Uri)))
                        {
                            var bytes = System.Text.Encoding.UTF8.GetBytes(HostText.Get("H033"));
                            args.Response = environment.CreateWebResourceResponse(new MemoryStream(bytes), 403, "TwinCAT read-only chat", "Content-Type: application/json; charset=utf-8");
                        }
                        else if (ChatContextPolicy.IsPromptRequest(args.Request.Method, new Uri(args.Request.Uri), out var session)
                            && (!CanPromptCurrentChat() || session != _chatSelection.sessionId))
                        {
                            var bytes = System.Text.Encoding.UTF8.GetBytes(HostText.Get("H035"));
                            args.Response = environment.CreateWebResourceResponse(new MemoryStream(bytes), 403, "TwinCAT chat binding required", "Content-Type: application/json; charset=utf-8");
                        }
                    };
                }
                _origin = origin;
                // Sign in natively before the first page load so OpenChamber's
                // password screen never appears. A failure keeps that screen as fallback.
                await SignInBrowserAsync(port);
                if (_disposed) return;
                _navigationGeneration = generation;
                _browser.CoreWebView2.Navigate(ChatNavigationUrl(origin));
                _chatHealth.Start();
            }
            catch
            {
                if (!_disposed)
                {
                    _chatConnection.Fail(generation, HostText.Get("H037"));
                    ShowChatStatus();
                }
            }
            finally { _connecting = false; }
        }

        private async System.Threading.Tasks.Task<bool> SignInBrowserAsync(int port)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            try
            {
                if (!_chatCredentials.Exists || _browser.CoreWebView2 == null) return false;
                var cookie = await NativeChatLogin.SignInAsync(port, _chatCredentials.Load());
                await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
                if (_disposed || _browser.CoreWebView2 == null) return false;
                var manager = _browser.CoreWebView2.CookieManager;
                var value = manager.CreateCookie(cookie.Name, cookie.Value, "127.0.0.1", "/");
                value.IsHttpOnly = true;
                value.SameSite = CoreWebView2CookieSameSiteKind.Strict;
                value.Expires = DateTime.Now.AddSeconds(cookie.MaxAgeSeconds);
                manager.AddOrUpdateCookie(value);
                return true;
            }
            catch { return false; }
        }

        private void OnChatNavigationStarting(object sender, CoreWebView2NavigationStartingEventArgs args)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            if (_disposed || !ReferenceEquals(sender, _browser.CoreWebView2) || !Allowed(args.Uri)) { args.Cancel = true; return; }
            ResetLoading();
            _chatDocumentGeneration++;
            _settledProfileRequest = null;
            _preparedProject = null; _mcpFailureKey = null;
            _chatAdapterReady = false; _chatSelection = null; _chatBinding = null;
            RenderChatBinding();
            _navigationGeneration = _chatConnection.Generation;
            _chatConnection.Navigating(args.NavigationId);
            ShowChatStatus();
            _chatReadyTimeout.Start();
        }
#pragma warning disable VSTHRD100 // WebView2 navigation event handler.
        private async void OnChatNavigationCompleted(object sender, CoreWebView2NavigationCompletedEventArgs args)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            if (_disposed || !ReferenceEquals(sender, _browser.CoreWebView2) || _navigationGeneration != _chatConnection.Generation) return;
            if (args.NavigationId != _chatConnection.NavigationId) return;
            _chatHealthFailures = 0;
            _chatConnection.Completed(args.NavigationId, args.IsSuccess, args.HttpStatusCode, args.WebErrorStatus.ToString());
            ShowChatStatus();
            if (args.IsSuccess && args.NavigationId == _chatConnection.NavigationId && args.HttpStatusCode >= 200 && args.HttpStatusCode < 400)
            {
                _chatReconnectAttempts = 0;
                _chatReconnect.Stop();
                await InitializeChatAdapterAsync(_chatConnection.Generation);
            }
        }
#pragma warning restore VSTHRD100
        private void ShowChatStatus()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            if (_disposed) return;
            _chatStatus.Text = !_chatAdapterReady ? _chatConnection.Message
                : _chatSelection?.authenticated == true ? HostText.Get("H038")
                : HostText.Get("H039");
            if (_chatConnection.Phase == "failed")
            {
                _browser.Visibility = Visibility.Collapsed;
                _chatAdapterReady = false; _chatSelection = null; _chatBinding = null;
            }
            RenderChatBinding();
        }
#pragma warning disable VSTHRD100 // WPF timer callback; exceptions stay inside the UI boundary.
        private async void OnChatServiceStopped(NativeChatSession session)
        {
            try
            {
                await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
                if (_disposed || _chatSession != session) return;
                _chatHealthFailures = 0;
                FailChatHealth("H040");
            }
            catch { /* The dispatcher may already be shutting down. */ }
        }
        private async void CheckChatHealth(object sender, EventArgs args)
        {
            try
            {
                await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
                if (_disposed || _checkingChatHealth || _connecting || _origin == null) return;
                _checkingChatHealth = true;
                var generation = _chatConnection.Generation;
                var documentGeneration = _chatDocumentGeneration;
                try
                {
                    if (_chatSession != null && !_chatSession.IsRunning)
                    {
                        _chatHealthFailures = 0;
                        FailChatHealth("H040");
                        return;
                    }

                    var ready = await NativeChatSession.IsProtectedServiceReadyAsync(_origin.Port);
                    if (_disposed || !_chatHealth.IsEnabled || generation != _chatConnection.Generation || documentGeneration != _chatDocumentGeneration) return;
                    if (!ready)
                    {
                        if (++_chatHealthFailures >= 3) FailChatHealth("H041");
                        return;
                    }

                    _chatHealthFailures = 0;
                    await PollChatSelectionAsync();
                    ShowChatStatus();
                    RefreshSidebar(false);
                }
                finally { _checkingChatHealth = false; }
            }
            catch { }
        }
#pragma warning restore VSTHRD100

        private void FailChatHealth(string messageKey)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            _chatHealth.Stop();
            _chatConnection.Fail(_chatConnection.Generation, HostText.Get(messageKey));
            ShowChatStatus();
            ScheduleChatReconnect();
        }

        internal static string ChatNavigationUrl(Uri origin) => origin.AbsoluteUri + "?surface=desktop";

        private bool Allowed(string url)
        {
            Uri uri;
            return _origin != null && Uri.TryCreate(url, UriKind.Absolute, out uri) && uri.Scheme == _origin.Scheme
                && uri.Host == _origin.Host && uri.Port == _origin.Port && string.IsNullOrEmpty(uri.UserInfo);
        }
        private bool AllowedResource(string url)
        {
            if (Allowed(url)) return true;
            Uri uri;
            return _origin != null && Uri.TryCreate(url, UriKind.Absolute, out uri)
                && uri.Scheme == "ws" && uri.Host == _origin.Host && uri.Port == _origin.Port
                && string.IsNullOrEmpty(uri.UserInfo);
        }

        public void Dispose()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            if (_disposed) return;
            _disposed = true;
            DisposeEngineering();
            HostText.Changed -= OnLanguageChanged;
            SizeChanged -= OnSidebarSizeChanged;
            PreviewMouseDown -= OnSidebarOutsideMouseDown;
            _projectChatPicker?.Dispose();
            _sidebarHost.Child = null;
            _chatConnection.Dispose();
            _chatHealth.Stop();
            _chatHealth.Tick -= CheckChatHealth;
            _viewHold.Stop();
            _chatReadyTimeout.Stop();
            _chatReadyTimeout.Tick -= OnChatReadinessTimeout;
            _splashRun.BeginAnimation(TranslateTransform.XProperty, null);
            DisposeChatIntegration();
            _knowledgeCancellation?.Cancel();
            _chatSession?.Dispose();
            _chatSession = null;
            _tracker?.Dispose();
            _tracker = null;
            _chatSnapshotReader = null;
            if (_solutionEvents != null) { _solutionEvents.Opened -= Invalidate; _solutionEvents.AfterClosing -= Invalidate; }
            _reader = null;
            _boundDte = null;
            _menuPopup.IsOpen = false; _previewPopup.IsOpen = false;
            _source.Clear();
            _diagnosticSource.Clear();
            _browser.Dispose();
        }
    }
}
