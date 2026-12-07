using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;

namespace AttendAI.Desktop;

public sealed class SyncServer : IDisposable
{
    private readonly int _port;
    private readonly string _pwaRoot;
    private readonly string _rosterPath;
    private readonly string _logsPath;
    private readonly object _fileLock = new();
    private HttpListener? _listener;
    private CancellationTokenSource? _cts;

    public bool IsRunning => _listener is { IsListening: true };
    public string ActivePrefix { get; private set; } = string.Empty;
    public event Action? LogsUpdated;

    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        WriteIndented = true,
        PropertyNameCaseInsensitive = true
    };

    private static readonly Dictionary<string, string> MimeTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        [".html"] = "text/html; charset=utf-8",
        [".css"] = "text/css; charset=utf-8",
        [".js"] = "application/javascript; charset=utf-8",
        [".json"] = "application/json; charset=utf-8",
        [".webmanifest"] = "application/manifest+json; charset=utf-8",
        [".svg"] = "image/svg+xml",
        [".png"] = "image/png",
        [".jpg"] = "image/jpeg",
        [".jpeg"] = "image/jpeg"
    };

    public SyncServer(int port = 3000)
    {
        _port = port;
        var v1Root = ResolveV1Root();
        _pwaRoot = Path.Combine(v1Root, "mobile-pwa");
        var dataDir = Path.Combine(v1Root, "data");
        Directory.CreateDirectory(dataDir);
        _rosterPath = Path.Combine(dataDir, "roster.json");
        _logsPath = Path.Combine(dataDir, "logs.json");
        if (!File.Exists(_rosterPath)) File.WriteAllText(_rosterPath, "[]");
        if (!File.Exists(_logsPath)) File.WriteAllText(_logsPath, "[]");
    }

    private static string ResolveV1Root()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        for (int i = 0; i < 6 && dir != null; i++)
        {
            if (Directory.Exists(Path.Combine(dir.FullName, "mobile-pwa")))
            {
                return dir.FullName;
            }
            var v1Candidate = Path.Combine(dir.FullName, "v1");
            if (Directory.Exists(Path.Combine(v1Candidate, "mobile-pwa")))
            {
                return v1Candidate;
            }
            dir = dir.Parent;
        }
        return @"C:\Users\shemm\attendance-pwa\v1";
    }

    public string Start()
    {
        Stop();
        _cts = new CancellationTokenSource();

        // Try wildcard prefix first (allows LAN access), fall back to localhost if not elevated
        var prefixes = new[] { $"http://+:{_port}/", $"http://localhost:{_port}/" };
        foreach (var prefix in prefixes)
        {
            var listener = new HttpListener();
            listener.Prefixes.Add(prefix);
            try
            {
                listener.Start();
                _listener = listener;
                ActivePrefix = prefix;
                _ = Task.Run(() => ListenLoopAsync(listener, _cts.Token));
                return prefix;
            }
            catch
            {
                listener.Close();
            }
        }

        throw new InvalidOperationException($"Could not bind HTTP port {_port}. Check if another server is using it.");
    }

    public void Stop()
    {
        try { _cts?.Cancel(); } catch { }
        try { _listener?.Stop(); _listener?.Close(); } catch { }
        _listener = null;
        ActivePrefix = string.Empty;
    }

    public static string GetLanUrl(int port = 3000)
    {
        foreach (var ni in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (ni.OperationalStatus != OperationalStatus.Up ||
                ni.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
            foreach (var ip in ni.GetIPProperties().UnicastAddresses)
            {
                if (ip.Address.AddressFamily == AddressFamily.InterNetwork)
                {
                    return $"http://{ip.Address}:{port}/";
                }
            }
        }
        return $"http://localhost:{port}/";
    }

    public List<RosterPerson> GetRoster()
    {
        lock (_fileLock)
        {
            var raw = File.ReadAllText(_rosterPath);
            var list = JsonSerializer.Deserialize<List<RosterPerson>>(raw, JsonOpts) ?? new();
            return list.OrderBy(p => p.Name, StringComparer.OrdinalIgnoreCase).ToList();
        }
    }

    public void SavePerson(RosterPerson person)
    {
        lock (_fileLock)
        {
            var list = JsonSerializer.Deserialize<List<RosterPerson>>(File.ReadAllText(_rosterPath), JsonOpts) ?? new();
            person.UpdatedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            var idx = list.FindIndex(p => p.Id == person.Id);
            if (idx >= 0) list[idx] = person;
            else list.Add(person);
            File.WriteAllText(_rosterPath, JsonSerializer.Serialize(list, JsonOpts));
        }
    }

    public void DeletePerson(string id)
    {
        lock (_fileLock)
        {
            var list = JsonSerializer.Deserialize<List<RosterPerson>>(File.ReadAllText(_rosterPath), JsonOpts) ?? new();
            list.RemoveAll(p => p.Id == id);
            File.WriteAllText(_rosterPath, JsonSerializer.Serialize(list, JsonOpts));
        }
    }

    public List<AttendanceLog> GetLogs()
    {
        lock (_fileLock)
        {
            var raw = File.ReadAllText(_logsPath);
            var list = JsonSerializer.Deserialize<List<AttendanceLog>>(raw, JsonOpts) ?? new();
            return list.OrderByDescending(l => l.Timestamp).ToList();
        }
    }

    public int AddLogs(IEnumerable<AttendanceLog> incoming)
    {
        int added = 0;
        lock (_fileLock)
        {
            var list = JsonSerializer.Deserialize<List<AttendanceLog>>(File.ReadAllText(_logsPath), JsonOpts) ?? new();
            var existingIds = list.Select(l => l.Id).ToHashSet();
            foreach (var item in incoming)
            {
                if (string.IsNullOrWhiteSpace(item.Id) || existingIds.Contains(item.Id)) continue;
                list.Add(item);
                existingIds.Add(item.Id);
                added++;
            }
            if (added > 0)
            {
                File.WriteAllText(_logsPath, JsonSerializer.Serialize(list, JsonOpts));
            }
        }
        if (added > 0) LogsUpdated?.Invoke();
        return added;
    }

    public void ClearLogs()
    {
        lock (_fileLock)
        {
            File.WriteAllText(_logsPath, "[]");
        }
    }

    private async Task ListenLoopAsync(HttpListener listener, CancellationToken ct)
    {
        while (!ct.IsCancellationRequested && listener.IsListening)
        {
            try
            {
                var ctx = await listener.GetContextAsync();
                _ = Task.Run(() => HandleRequestAsync(ctx), ct);
            }
            catch
            {
                if (ct.IsCancellationRequested) break;
            }
        }
    }

    private async Task HandleRequestAsync(HttpListenerContext ctx)
    {
        var req = ctx.Request;
        var res = ctx.Response;
        AddCorsHeaders(res);

        if (req.HttpMethod == "OPTIONS")
        {
            res.StatusCode = 204;
            res.Close();
            return;
        }

        var path = req.Url?.AbsolutePath ?? "/";

        try
        {
            if (path == "/api/status" && req.HttpMethod == "GET")
            {
                await WriteJsonAsync(res, 200, new
                {
                    ok = true,
                    port = _port,
                    rosterCount = GetRoster().Count,
                    logsCount = GetLogs().Count
                });
                return;
            }

            if (path == "/api/roster" && req.HttpMethod == "GET")
            {
                await WriteJsonAsync(res, 200, new RosterResponse { Roster = GetRoster() });
                return;
            }

            if (path == "/api/logs" && req.HttpMethod == "GET")
            {
                await WriteJsonAsync(res, 200, new { logs = GetLogs() });
                return;
            }

            if (path == "/api/logs" && req.HttpMethod == "POST")
            {
                using var reader = new StreamReader(req.InputStream, req.ContentEncoding);
                var body = await reader.ReadToEndAsync();
                var payload = JsonSerializer.Deserialize<LogsPayload>(body, JsonOpts);
                int added = payload?.Logs != null ? AddLogs(payload.Logs) : 0;
                await WriteJsonAsync(res, 200, new { ok = true, added });
                return;
            }

            // Serve PWA static files
            await ServeStaticAsync(res, path);
        }
        catch (Exception ex)
        {
            await WriteJsonAsync(res, 500, new { error = ex.Message });
        }
    }

    private async Task ServeStaticAsync(HttpListenerResponse res, string urlPath)
    {
        var rel = urlPath == "/" ? "index.html" : urlPath.TrimStart('/').Replace('/', Path.DirectorySeparatorChar);
        var full = Path.GetFullPath(Path.Combine(_pwaRoot, rel));
        if (!full.StartsWith(_pwaRoot, StringComparison.OrdinalIgnoreCase) || !File.Exists(full))
        {
            res.StatusCode = 404;
            res.Close();
            return;
        }

        var ext = Path.GetExtension(full);
        res.ContentType = MimeTypes.TryGetValue(ext, out var mime) ? mime : "application/octet-stream";
        var bytes = await File.ReadAllBytesAsync(full);
        res.ContentLength64 = bytes.Length;
        await res.OutputStream.WriteAsync(bytes);
        res.Close();
    }

    private static void AddCorsHeaders(HttpListenerResponse res)
    {
        res.Headers["Access-Control-Allow-Origin"] = "*";
        res.Headers["Access-Control-Allow-Methods"] = "GET, POST, DELETE, OPTIONS";
        res.Headers["Access-Control-Allow-Headers"] = "Content-Type, Bypass-Tunnel-Reminder, ngrok-skip-browser-warning";
    }

    private static async Task WriteJsonAsync(HttpListenerResponse res, int status, object payload)
    {
        res.StatusCode = status;
        res.ContentType = "application/json; charset=utf-8";
        var bytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(payload, JsonOpts));
        res.ContentLength64 = bytes.Length;
        await res.OutputStream.WriteAsync(bytes);
        res.Close();
    }

    public void Dispose() => Stop();
}
