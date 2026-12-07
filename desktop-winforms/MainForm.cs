using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Text;

namespace AttendAI.Desktop;

public sealed class MainForm : Form
{
    private readonly SyncServer _server = new(3000);

    private readonly Color _bg = Color.FromArgb(11, 17, 32);
    private readonly Color _surface = Color.FromArgb(19, 28, 49);
    private readonly Color _surface2 = Color.FromArgb(28, 39, 66);
    private readonly Color _text = Color.FromArgb(248, 250, 252);
    private readonly Color _muted = Color.FromArgb(148, 163, 184);
    private readonly Color _accent = Color.FromArgb(56, 189, 248);
    private readonly Color _success = Color.FromArgb(16, 185, 129);
    private readonly Color _danger = Color.FromArgb(239, 68, 68);

    // Header
    private Label _lblServerStatus = null!;
    private TextBox _txtMobileUrl = null!;

    // Roster tab
    private TextBox _txtName = null!;
    private TextBox _txtRole = null!;
    private PictureBox _picIdPreview = null!;
    private DataGridView _gridRoster = null!;
    private Button _btnCancelEdit = null!;
    private string? _editingPersonId;
    private string _selectedPhotoDataUrl = string.Empty;

    // Logs tab
    private DataGridView _gridLogs = null!;
    private PictureBox _picLogSnapshot = null!;
    private Label _lblLogReasoning = null!;
    private List<AttendanceLog> _currentLogs = new();

    public MainForm()
    {
        Text = "AttendAI Desktop — WinForms Console";
        Size = new Size(1120, 720);
        MinimumSize = new Size(920, 600);
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = _bg;
        ForeColor = _text;
        Font = new Font("Segoe UI", 9.5f);

        BuildLayout();
        _server.LogsUpdated += () =>
        {
            if (IsHandleCreated) BeginInvoke(LoadLogs);
        };

        Load += (_, _) =>
        {
            StartSyncServer();
            LoadRoster();
            LoadLogs();
        };
        FormClosing += (_, _) => _server.Dispose();
    }

    private void BuildLayout()
    {
        // Top Header
        var header = new Panel
        {
            Dock = DockStyle.Top,
            Height = 68,
            BackColor = _surface,
            Padding = new Padding(16, 10, 16, 10)
        };

        var title = new Label
        {
            Text = "AttendAI Desktop Console",
            Font = new Font("Segoe UI", 13f, FontStyle.Bold),
            ForeColor = _text,
            AutoSize = true,
            Location = new Point(16, 10)
        };

        var subtitle = new Label
        {
            Text = "Enroll initial names & ID pictures and monitor synced mobile check-ins",
            ForeColor = _muted,
            AutoSize = true,
            Location = new Point(16, 36)
        };

        _lblServerStatus = new Label
        {
            Text = "Starting...",
            ForeColor = _success,
            Font = new Font("Segoe UI", 9f, FontStyle.Bold),
            AutoSize = true,
            Anchor = AnchorStyles.Top | AnchorStyles.Right,
            Location = new Point(540, 22)
        };

        _txtMobileUrl = new TextBox
        {
            ReadOnly = true,
            BackColor = _surface2,
            ForeColor = _accent,
            BorderStyle = BorderStyle.FixedSingle,
            Width = 240,
            Anchor = AnchorStyles.Top | AnchorStyles.Right,
            Location = new Point(760, 20)
        };

        var btnCopyUrl = MakeButton("Copy URL", _surface2, _text, 88, 28);
        btnCopyUrl.Anchor = AnchorStyles.Top | AnchorStyles.Right;
        btnCopyUrl.Location = new Point(1008, 19);
        btnCopyUrl.Click += (_, _) =>
        {
            if (!string.IsNullOrWhiteSpace(_txtMobileUrl.Text))
            {
                Clipboard.SetText(_txtMobileUrl.Text);
                MessageBox.Show("Mobile PWA URL copied to clipboard.", "AttendAI", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
        };

        header.Controls.AddRange([title, subtitle, _lblServerStatus, _txtMobileUrl, btnCopyUrl]);

        // Tabs
        var tabs = new TabControl
        {
            Dock = DockStyle.Fill,
            Padding = new Point(14, 6)
        };

        var tabRoster = new TabPage("  1. Roster & ID Pictures  ") { BackColor = _bg, Padding = new Padding(12) };
        var tabLogs = new TabPage("  2. Synced Attendance Logs  ") { BackColor = _bg, Padding = new Padding(12) };

        BuildRosterTab(tabRoster);
        BuildLogsTab(tabLogs);

        tabs.TabPages.Add(tabRoster);
        tabs.TabPages.Add(tabLogs);

        Controls.Add(tabs);
        Controls.Add(header);
    }

    private void BuildRosterTab(TabPage page)
    {
        var split = new SplitContainer
        {
            Dock = DockStyle.Fill,
            SplitterDistance = 340,
            FixedPanel = FixedPanel.Panel1,
            BackColor = _bg
        };

        // Left Form Panel
        var formPanel = new Panel
        {
            Dock = DockStyle.Fill,
            BackColor = _surface,
            Padding = new Padding(16)
        };

        var lblFormTitle = new Label
        {
            Text = "Enroll / Edit Person",
            Font = new Font("Segoe UI", 11f, FontStyle.Bold),
            AutoSize = true,
            Location = new Point(16, 14)
        };

        var lblName = new Label { Text = "Full Name *", ForeColor = _muted, AutoSize = true, Location = new Point(16, 50) };
        _txtName = new TextBox
        {
            BackColor = _surface2,
            ForeColor = _text,
            BorderStyle = BorderStyle.FixedSingle,
            Width = 295,
            Location = new Point(16, 72)
        };

        var lblRole = new Label { Text = "ID / Role / Department", ForeColor = _muted, AutoSize = true, Location = new Point(16, 108) };
        _txtRole = new TextBox
        {
            BackColor = _surface2,
            ForeColor = _text,
            BorderStyle = BorderStyle.FixedSingle,
            Width = 295,
            Location = new Point(16, 130)
        };

        var lblPhoto = new Label { Text = "ID Picture", ForeColor = _muted, AutoSize = true, Location = new Point(16, 168) };
        _picIdPreview = new PictureBox
        {
            Size = new Size(180, 180),
            Location = new Point(16, 190),
            BackColor = _surface2,
            BorderStyle = BorderStyle.FixedSingle,
            SizeMode = PictureBoxSizeMode.Zoom
        };

        var btnBrowsePhoto = MakeButton("Browse ID Picture...", _surface2, _text, 180, 34);
        btnBrowsePhoto.Location = new Point(16, 380);
        btnBrowsePhoto.Click += (_, _) => BrowseIdPicture();

        var btnSave = MakeButton("Save to Roster", _accent, Color.FromArgb(8, 47, 73), 180, 38);
        btnSave.Font = new Font("Segoe UI", 9.5f, FontStyle.Bold);
        btnSave.Location = new Point(16, 428);
        btnSave.Click += (_, _) => SavePerson();

        _btnCancelEdit = MakeButton("Cancel Edit", _surface2, _muted, 105, 38);
        _btnCancelEdit.Location = new Point(206, 428);
        _btnCancelEdit.Visible = false;
        _btnCancelEdit.Click += (_, _) => ResetRosterForm();

        formPanel.Controls.AddRange([
            lblFormTitle, lblName, _txtName, lblRole, _txtRole,
            lblPhoto, _picIdPreview, btnBrowsePhoto, btnSave, _btnCancelEdit
        ]);

        // Right Roster Grid
        var rightPanel = new Panel { Dock = DockStyle.Fill, BackColor = _surface, Padding = new Padding(12) };
        var topActions = new FlowLayoutPanel { Dock = DockStyle.Top, Height = 42, FlowDirection = FlowDirection.RightToLeft };

        var btnDelete = MakeButton("Remove Selected", _danger, _text, 135, 32);
        btnDelete.Click += (_, _) => DeleteSelectedPerson();

        var btnEdit = MakeButton("Edit Selected", _surface2, _text, 115, 32);
        btnEdit.Click += (_, _) => EditSelectedPerson();

        topActions.Controls.AddRange([btnDelete, btnEdit]);

        _gridRoster = CreateStyledGrid();
        _gridRoster.RowTemplate.Height = 56;
        _gridRoster.Columns.Add(new DataGridViewImageColumn { Name = "Photo", HeaderText = "ID Photo", Width = 64, ImageLayout = DataGridViewImageCellLayout.Zoom });
        _gridRoster.Columns.Add(new DataGridViewTextBoxColumn { Name = "Name", HeaderText = "Full Name", Width = 180 });
        _gridRoster.Columns.Add(new DataGridViewTextBoxColumn { Name = "Role", HeaderText = "ID / Role", Width = 180 });
        _gridRoster.Columns.Add(new DataGridViewTextBoxColumn { Name = "Updated", HeaderText = "Updated", AutoSizeMode = DataGridViewAutoSizeColumnMode.Fill });

        rightPanel.Controls.Add(_gridRoster);
        rightPanel.Controls.Add(topActions);

        split.Panel1.Controls.Add(formPanel);
        split.Panel2.Controls.Add(rightPanel);
        page.Controls.Add(split);
    }

    private void BuildLogsTab(TabPage page)
    {
        var split = new SplitContainer
        {
            Dock = DockStyle.Fill,
            SplitterDistance = 720,
            FixedPanel = FixedPanel.Panel2,
            BackColor = _bg
        };

        var leftPanel = new Panel { Dock = DockStyle.Fill, BackColor = _surface, Padding = new Padding(12) };
        var toolbar = new FlowLayoutPanel { Dock = DockStyle.Top, Height = 42, FlowDirection = FlowDirection.LeftToRight };

        var btnRefresh = MakeButton("Refresh", _surface2, _text, 90, 32);
        btnRefresh.Click += (_, _) => LoadLogs();

        var btnExport = MakeButton("Export CSV", _accent, Color.FromArgb(8, 47, 73), 105, 32);
        btnExport.Click += (_, _) => ExportLogsCsv();

        var btnClear = MakeButton("Clear All", _danger, _text, 90, 32);
        btnClear.Click += (_, _) =>
        {
            if (MessageBox.Show("Clear all synced logs?", "AttendAI", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) == DialogResult.Yes)
            {
                _server.ClearLogs();
                LoadLogs();
            }
        };

        toolbar.Controls.AddRange([btnRefresh, btnExport, btnClear]);

        _gridLogs = CreateStyledGrid();
        _gridLogs.Columns.Add(new DataGridViewTextBoxColumn { Name = "Time", HeaderText = "Time", Width = 140 });
        _gridLogs.Columns.Add(new DataGridViewTextBoxColumn { Name = "Name", HeaderText = "Person", Width = 150 });
        _gridLogs.Columns.Add(new DataGridViewTextBoxColumn { Name = "Action", HeaderText = "Action", Width = 70 });
        _gridLogs.Columns.Add(new DataGridViewTextBoxColumn { Name = "Status", HeaderText = "Status", Width = 80 });
        _gridLogs.Columns.Add(new DataGridViewTextBoxColumn { Name = "Score", HeaderText = "Score", Width = 65 });
        _gridLogs.Columns.Add(new DataGridViewTextBoxColumn { Name = "Method", HeaderText = "Method", Width = 100 });
        _gridLogs.Columns.Add(new DataGridViewTextBoxColumn { Name = "Note", HeaderText = "Note", AutoSizeMode = DataGridViewAutoSizeColumnMode.Fill });
        _gridLogs.SelectionChanged += (_, _) => ShowSelectedLogDetail();

        leftPanel.Controls.Add(_gridLogs);
        leftPanel.Controls.Add(toolbar);

        // Right Snapshot Preview
        var detailPanel = new Panel { Dock = DockStyle.Fill, BackColor = _surface, Padding = new Padding(14) };
        var lblDet = new Label { Text = "Capture Snapshot", Font = new Font("Segoe UI", 10.5f, FontStyle.Bold), Dock = DockStyle.Top, Height = 28 };
        _picLogSnapshot = new PictureBox
        {
            Dock = DockStyle.Top,
            Height = 250,
            BackColor = _surface2,
            BorderStyle = BorderStyle.FixedSingle,
            SizeMode = PictureBoxSizeMode.Zoom
        };
        _lblLogReasoning = new Label
        {
            Dock = DockStyle.Fill,
            ForeColor = _muted,
            Padding = new Padding(0, 12, 0, 0),
            Text = "Select a log row to view its live camera snapshot and AI reasoning."
        };

        detailPanel.Controls.Add(_lblLogReasoning);
        detailPanel.Controls.Add(_picLogSnapshot);
        detailPanel.Controls.Add(lblDet);

        split.Panel1.Controls.Add(leftPanel);
        split.Panel2.Controls.Add(detailPanel);
        page.Controls.Add(split);
    }

    private DataGridView CreateStyledGrid()
    {
        var g = new DataGridView
        {
            Dock = DockStyle.Fill,
            AllowUserToAddRows = false,
            AllowUserToDeleteRows = false,
            ReadOnly = true,
            SelectionMode = DataGridViewSelectionMode.FullRowSelect,
            MultiSelect = false,
            RowHeadersVisible = false,
            BackgroundColor = _bg,
            GridColor = Color.FromArgb(30, 41, 59),
            BorderStyle = BorderStyle.None,
            EnableHeadersVisualStyles = false
        };
        g.ColumnHeadersDefaultCellStyle.BackColor = _surface2;
        g.ColumnHeadersDefaultCellStyle.ForeColor = _text;
        g.ColumnHeadersDefaultCellStyle.Font = new Font("Segoe UI", 9f, FontStyle.Bold);
        g.DefaultCellStyle.BackColor = _surface;
        g.DefaultCellStyle.ForeColor = _text;
        g.DefaultCellStyle.SelectionBackColor = Color.FromArgb(2, 132, 199);
        g.DefaultCellStyle.SelectionForeColor = Color.White;
        return g;
    }

    private Button MakeButton(string text, Color bg, Color fg, int w, int h) => new()
    {
        Text = text,
        BackColor = bg,
        ForeColor = fg,
        FlatStyle = FlatStyle.Flat,
        Size = new Size(w, h),
        Cursor = Cursors.Hand,
        FlatAppearance = { BorderSize = 0 }
    };

    private void StartSyncServer()
    {
        try
        {
            var prefix = _server.Start();
            _lblServerStatus.Text = $"Sync Server Active ({prefix})";
            _lblServerStatus.ForeColor = _success;
            _txtMobileUrl.Text = SyncServer.GetLanUrl(3000);
        }
        catch (Exception ex)
        {
            _lblServerStatus.Text = "Server Error";
            _lblServerStatus.ForeColor = _danger;
            MessageBox.Show(ex.Message, "Sync Server", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }

    private void BrowseIdPicture()
    {
        using var ofd = new OpenFileDialog
        {
            Title = "Select ID Picture",
            Filter = "Image Files|*.jpg;*.jpeg;*.png;*.bmp;*.webp"
        };
        if (ofd.ShowDialog() != DialogResult.OK) return;

        try
        {
            using var original = Image.FromFile(ofd.FileName);
            _selectedPhotoDataUrl = ResizeImageToJpegDataUrl(original, 640);
            _picIdPreview.Image?.Dispose();
            _picIdPreview.Image = DataUrlToImage(_selectedPhotoDataUrl);
        }
        catch (Exception ex)
        {
            MessageBox.Show($"Could not load image: {ex.Message}", "Error", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    private void SavePerson()
    {
        var name = _txtName.Text.Trim();
        var role = _txtRole.Text.Trim();
        if (string.IsNullOrEmpty(name))
        {
            MessageBox.Show("Please enter a full name.", "Validation", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }
        if (string.IsNullOrEmpty(_selectedPhotoDataUrl))
        {
            MessageBox.Show("Please select an ID picture.", "Validation", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }

        var person = new RosterPerson
        {
            Id = _editingPersonId ?? Guid.NewGuid().ToString(),
            Name = name,
            Role = role,
            ReferencePhoto = _selectedPhotoDataUrl
        };

        _server.SavePerson(person);
        ResetRosterForm();
        LoadRoster();
    }

    private void EditSelectedPerson()
    {
        if (_gridRoster.SelectedRows.Count == 0) return;
        if (_gridRoster.SelectedRows[0].Tag is not RosterPerson person) return;

        _editingPersonId = person.Id;
        _txtName.Text = person.Name;
        _txtRole.Text = person.Role;
        _selectedPhotoDataUrl = person.ReferencePhoto;
        _picIdPreview.Image?.Dispose();
        _picIdPreview.Image = DataUrlToImage(person.ReferencePhoto);
        _btnCancelEdit.Visible = true;
    }

    private void DeleteSelectedPerson()
    {
        if (_gridRoster.SelectedRows.Count == 0) return;
        if (_gridRoster.SelectedRows[0].Tag is not RosterPerson person) return;

        if (MessageBox.Show($"Remove {person.Name} from shared roster?", "Confirm", MessageBoxButtons.YesNo, MessageBoxIcon.Question) == DialogResult.Yes)
        {
            _server.DeletePerson(person.Id);
            LoadRoster();
        }
    }

    private void ResetRosterForm()
    {
        _editingPersonId = null;
        _selectedPhotoDataUrl = string.Empty;
        _txtName.Clear();
        _txtRole.Clear();
        _picIdPreview.Image?.Dispose();
        _picIdPreview.Image = null;
        _btnCancelEdit.Visible = false;
    }

    private void LoadRoster()
    {
        _gridRoster.Rows.Clear();
        foreach (var p in _server.GetRoster())
        {
            var thumb = DataUrlToImage(p.ReferencePhoto);
            var updated = DateTimeOffset.FromUnixTimeMilliseconds(p.UpdatedAt).ToLocalTime().ToString("g");
            int idx = _gridRoster.Rows.Add(thumb, p.Name, p.Role, updated);
            _gridRoster.Rows[idx].Tag = p;
        }
    }

    private void LoadLogs()
    {
        _currentLogs = _server.GetLogs();
        _gridLogs.Rows.Clear();
        foreach (var l in _currentLogs)
        {
            var time = DateTimeOffset.FromUnixTimeMilliseconds(l.Timestamp).ToLocalTime().ToString("g");
            var action = l.Action == "out" ? "OUT" : "IN";
            var status = l.Matched ? "PASS" : "REVIEW";
            int idx = _gridLogs.Rows.Add(time, l.PersonName, action, status, $"{l.Score}%", l.Method, l.Note);
            _gridLogs.Rows[idx].Tag = l;
        }
    }

    private void ShowSelectedLogDetail()
    {
        if (_gridLogs.SelectedRows.Count == 0) return;
        if (_gridLogs.SelectedRows[0].Tag is not AttendanceLog log) return;

        _picLogSnapshot.Image?.Dispose();
        _picLogSnapshot.Image = DataUrlToImage(log.Snapshot);
        _lblLogReasoning.Text = $"Person: {log.PersonName}\nScore: {log.Score}% ({log.Method})\nNote: {(string.IsNullOrEmpty(log.Note) ? "-" : log.Note)}\n\nAI Reasoning:\n{log.Reasoning}";
    }

    private void ExportLogsCsv()
    {
        if (_currentLogs.Count == 0) return;
        using var sfd = new SaveFileDialog
        {
            Filter = "CSV File|*.csv",
            FileName = $"attendance-logs-{DateTime.Now:yyyy-MM-dd}.csv"
        };
        if (sfd.ShowDialog() != DialogResult.OK) return;

        var sb = new StringBuilder();
        sb.AppendLine("Timestamp,Person,Role,Action,Status,Score,Method,Note,Reasoning");
        foreach (var l in _currentLogs)
        {
            var time = DateTimeOffset.FromUnixTimeMilliseconds(l.Timestamp).ToLocalTime().ToString("o");
            sb.AppendLine(string.Join(",",
                Csv(time), Csv(l.PersonName), Csv(l.PersonRole),
                Csv(l.Action), Csv(l.Matched ? "PASS" : "REVIEW"),
                l.Score, Csv(l.Method), Csv(l.Note), Csv(l.Reasoning)));
        }
        File.WriteAllText(sfd.FileName, sb.ToString(), Encoding.UTF8);
        MessageBox.Show("CSV exported successfully.", "AttendAI", MessageBoxButtons.OK, MessageBoxIcon.Information);
    }

    private static string Csv(string? v)
    {
        var s = v ?? string.Empty;
        return s.Contains('"') || s.Contains(',') || s.Contains('\n')
            ? $"\"{s.Replace("\"", "\"\"")}\""
            : s;
    }

    private static string ResizeImageToJpegDataUrl(Image img, int maxDim)
    {
        double scale = Math.Min(1.0, (double)maxDim / Math.Max(img.Width, img.Height));
        int w = Math.Max(1, (int)Math.Round(img.Width * scale));
        int h = Math.Max(1, (int)Math.Round(img.Height * scale));

        using var bmp = new Bitmap(w, h);
        using (var g = Graphics.FromImage(bmp))
        {
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.DrawImage(img, 0, 0, w, h);
        }

        using var ms = new MemoryStream();
        var encoder = ImageCodecInfo.GetImageEncoders().First(c => c.FormatID == ImageFormat.Jpeg.Guid);
        using var ep = new EncoderParameters(1);
        ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 86L);
        bmp.Save(ms, encoder, ep);
        return "data:image/jpeg;base64," + Convert.ToBase64String(ms.ToArray());
    }

    private static Image? DataUrlToImage(string? dataUrl)
    {
        if (string.IsNullOrWhiteSpace(dataUrl)) return null;
        int comma = dataUrl.IndexOf(',');
        var b64 = comma >= 0 ? dataUrl[(comma + 1)..] : dataUrl;
        try
        {
            var bytes = Convert.FromBase64String(b64);
            using var ms = new MemoryStream(bytes);
            using var tmp = Image.FromStream(ms);
            return new Bitmap(tmp);
        }
        catch
        {
            return null;
        }
    }
}
