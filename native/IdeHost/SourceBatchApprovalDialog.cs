using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Media;

namespace TwinCatAssistant.Native
{
    internal sealed class SourceBatchApprovalDialog : Window
    {
        internal ListBox Items { get; }
        internal ContentControl Preview { get; }
        internal Button Approve { get; }

        internal SourceBatchApprovalDialog(IReadOnlyList<SourceBatchItem> items, string projectFile)
        {
            Title = HostText.Get("EngineeringSourceBatchTitle");
            Width = 980; Height = 700; MinWidth = 760; MinHeight = 520;
            ResizeMode = ResizeMode.CanResize;

            var panel = new DockPanel { Margin = new Thickness(12) };
            Content = panel;
            var header = new StackPanel { Margin = new Thickness(0, 0, 0, 12) };
            DockPanel.SetDock(header, Dock.Top);
            panel.Children.Add(header);
            var edits = items.Count(item => item.Op == "edit");
            var summary = Label(HostText.Format("EngineeringSourceBatchSummary", items.Count, edits, items.Count - edits));
            summary.FontWeight = FontWeights.SemiBold;
            summary.FontSize = 17;
            header.Children.Add(summary);
            header.Children.Add(Label(HostText.Format("EngineeringSourceBatchProject", projectFile)));
            var persistence = Label(HostText.Get("EngineeringSourceBatchPersistence"));
            persistence.Margin = new Thickness(0, 6, 0, 0);
            header.Children.Add(persistence);

            var buttons = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right,
                Margin = new Thickness(0, 8, 0, 0) };
            DockPanel.SetDock(buttons, Dock.Bottom);
            panel.Children.Add(buttons);
            buttons.Children.Add(new Button { Content = HostText.Get("EngineeringSourceCancel"), IsCancel = true,
                MinWidth = 100, Margin = new Thickness(4) });
            Approve = new Button { Content = HostText.Get("EngineeringSourceBatchApply"), MinWidth = 100, Margin = new Thickness(4) };
            buttons.Children.Add(Approve);

            var split = new Grid();
            panel.Children.Add(split);
            split.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(260), MinWidth = 160 });
            split.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(8) });
            split.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star), MinWidth = 360 });
            Items = new ListBox();
            AutomationProperties.SetName(Items, HostText.Get("EngineeringSourceBatchItems"));
            ScrollViewer.SetHorizontalScrollBarVisibility(Items, ScrollBarVisibility.Disabled);
            split.Children.Add(Items);
            var splitter = new GridSplitter { HorizontalAlignment = HorizontalAlignment.Stretch, VerticalAlignment = VerticalAlignment.Stretch,
                ResizeDirection = GridResizeDirection.Columns, ResizeBehavior = GridResizeBehavior.PreviousAndNext };
            AutomationProperties.SetName(splitter, HostText.Get("EngineeringSourceBatchSplitter"));
            Grid.SetColumn(splitter, 1);
            split.Children.Add(splitter);
            Preview = new ContentControl { HorizontalContentAlignment = HorizontalAlignment.Stretch,
                VerticalContentAlignment = VerticalAlignment.Stretch };
            AutomationProperties.SetName(Preview, HostText.Get("EngineeringSourceBatchPreview"));
            Grid.SetColumn(Preview, 2);
            split.Children.Add(Preview);

            foreach (var item in items)
            {
                var name = item.Op == "edit"
                    ? "~ " + item.Target.Split('|').Last().Split('^').Last() + " [" + Section(item.Section) + "]"
                    : "+ " + item.Target + " [" + item.Creation["kind"] + "]";
                var row = new ListBoxItem { Content = new TextBlock { Text = name, TextTrimming = TextTrimming.CharacterEllipsis },
                    ToolTip = item.Op == "edit" ? item.Target + "\n" + Source(item.Source) : item.Target };
                AutomationProperties.SetName(row, name);
                Items.Items.Add(row);
            }
            Items.SelectionChanged += (sender, args) =>
            {
                var index = Items.SelectedIndex;
                Preview.Content = index < 0 ? null : items[index].Op == "edit"
                    ? BuildEdit(items[index]) : BuildCreation(items[index], items);
            };
            Items.SelectedIndex = 0;
        }

        private static FrameworkElement BuildEdit(SourceBatchItem item)
        {
            var panel = new DockPanel();
            var header = Label(HostText.Format("EngineeringSourceBatchEdit", item.Target, Section(item.Section),
                Source(item.Source), item.Revision));
            header.Margin = new Thickness(0, 0, 0, 8);
            DockPanel.SetDock(header, Dock.Top);
            panel.Children.Add(header);
            panel.Children.Add(SourceDiffView.Build(item.BeforeText, item.ProposedText, false));
            return panel;
        }

        private static FrameworkElement BuildCreation(SourceBatchItem item, IReadOnlyList<SourceBatchItem> items)
        {
            var review = new StackPanel();
            var creation = item.Creation;
            review.Children.Add(Label(HostText.Format("EngineeringSourceCreateSummary", item.Target, creation["kind"])));
            if (creation["returnType"] is string returnType)
                review.Children.Add(Label(HostText.Format("EngineeringSourceBatchReturnType", returnType)));
            if (creation["access"] is string access)
                review.Children.Add(Label(HostText.Format("EngineeringSourceBatchAccess", access)));
            if (Equals(creation["kind"], "property"))
            {
                review.Children.Add(Label(HostText.Format("EngineeringSourceBatchGetter", BooleanLabel(creation["createGet"]))));
                review.Children.Add(Label(HostText.Format("EngineeringSourceBatchSetter", BooleanLabel(creation["createSet"]))));
            }
            if (item.ParentBatchIndex is int predecessor)
                review.Children.Add(Label(HostText.Format("EngineeringSourceBatchPredecessor", predecessor + 1, items[predecessor].Target)));
            else if (item.Baseline != null)
                review.Children.Add(Label(HostText.Format("EngineeringSourceBatchExistingOwner", creation["parentPath"])));

            AddCode(review, "EngineeringSourceCreateDeclaration", creation["declarationText"] as string);
            AddCode(review, "EngineeringSourceCreateImplementation", creation["implementationText"] as string);
            return new ScrollViewer { Content = review, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
        }

        private static void AddCode(Panel panel, string key, string code)
        {
            if (code == null) return;
            var label = HostText.Get(key);
            panel.Children.Add(new TextBlock { Text = label, Margin = new Thickness(0, 8, 0, 2) });
            var text = new TextBox { Text = code, IsReadOnly = true, MinHeight = 70, MaxHeight = 195,
                FontFamily = new FontFamily("Consolas"), TextWrapping = TextWrapping.NoWrap,
                VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalScrollBarVisibility = ScrollBarVisibility.Auto };
            AutomationProperties.SetName(text, label);
            panel.Children.Add(text);
        }

        private static TextBlock Label(string text) => new TextBlock { Text = text, TextWrapping = TextWrapping.Wrap };
        private static string BooleanLabel(object value) => HostText.Get(Equals(value, true) ? "EngineeringSourceBatchYes" : "EngineeringSourceBatchNo");
        private static string Section(string section) => HostText.Get(section == "declaration"
            ? "EngineeringSourceBatchDeclaration" : "EngineeringSourceBatchImplementation");
        private static string Source(string source) => HostText.Get(source == SourceApprovalPayload.AutomationSource
            ? "EngineeringSourceBatchAutomation" : "EngineeringSourceBatchBuffer");
    }
}
