param([int]$Port = 38765)
$ErrorActionPreference = 'Stop'
# Web2Figma · Figma 本机中转：在本机 127.0.0.1 上提供任务队列，供 Figma 里的「本机中转」插件领取并执行。
# 任务文件放在本脚本同级的 queue 文件夹，结果写回 results 文件夹，插件心跳写入 status.json。
$relayCode = @'
using System;
using System.IO;
using System.Text;
using System.Net;
using System.Net.Sockets;
using System.Threading;
using System.Collections.Generic;
using System.Collections.Concurrent;
using System.Globalization;

namespace W2fRelay {
  public sealed class Server {
    private readonly string queueDir, runningDir, resultsDir, statusFile;
    private readonly List<TcpListener> listeners = new List<TcpListener>();
    private readonly object gate = new object();
    private volatile bool running;
    public readonly ConcurrentQueue<string> Events = new ConcurrentQueue<string>();
    public DateTime LastBeat = DateTime.MinValue;

    public Server(string dir) {
      queueDir = Path.Combine(dir, "queue");
      runningDir = Path.Combine(dir, "running");
      resultsDir = Path.Combine(dir, "results");
      statusFile = Path.Combine(dir, "status.json");
      Directory.CreateDirectory(queueDir);
      Directory.CreateDirectory(runningDir);
      Directory.CreateDirectory(resultsDir);
      // jobs left in "running" by a previous session go back to the queue
      foreach (string f in Directory.GetFiles(runningDir, "*.json")) {
        try { string dest = Path.Combine(queueDir, Path.GetFileName(f)); if (!File.Exists(dest)) File.Move(f, dest); } catch (IOException) { }
      }
    }

    public void Start(int port) {
      running = true;
      AddListener(IPAddress.Loopback, port, true);
      try { if (Socket.OSSupportsIPv6) AddListener(IPAddress.IPv6Loopback, port, false); } catch (Exception) { }
    }

    private void AddListener(IPAddress address, int port, bool required) {
      TcpListener listener = new TcpListener(address, port);
      try { listener.ExclusiveAddressUse = true; listener.Start(16); }
      catch (SocketException) { if (required) throw; return; }
      listeners.Add(listener);
      ThreadPool.QueueUserWorkItem(delegate(object state) {
        TcpListener l = (TcpListener)state;
        while (running) {
          try { TcpClient client = l.AcceptTcpClient(); ThreadPool.QueueUserWorkItem(delegate(object item) { Serve((TcpClient)item); }, client); }
          catch (SocketException) { if (!running) break; }
          catch (ObjectDisposedException) { break; }
        }
      }, listener);
    }

    public void Stop() {
      running = false;
      foreach (TcpListener l in listeners) { try { l.Stop(); } catch (Exception) { } }
    }

    private static string ReadLine(Stream stream) {
      StringBuilder sb = new StringBuilder();
      int b = -1;
      while ((b = stream.ReadByte()) >= 0) {
        if (b == '\n') break;
        if (b != '\r') sb.Append((char)b);
        if (sb.Length > 16384) return null;
      }
      if (b < 0 && sb.Length == 0) return null;
      return sb.ToString();
    }

    private static void Send(Stream stream, string status, string mime, byte[] body) {
      string head = "HTTP/1.1 " + status + "\r\nContent-Type: " + mime +
        "\r\nContent-Length: " + body.Length.ToString(CultureInfo.InvariantCulture) +
        "\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\n" +
        "Access-Control-Allow-Headers: *\r\nAccess-Control-Allow-Private-Network: true\r\nConnection: close\r\n\r\n";
      byte[] h = Encoding.ASCII.GetBytes(head);
      stream.Write(h, 0, h.Length);
      int offset = 0;
      while (offset < body.Length) { int n = Math.Min(131072, body.Length - offset); stream.Write(body, offset, n); offset += n; }
      stream.Flush();
    }

    private static string SafeId(string id) {
      if (String.IsNullOrEmpty(id) || id.Length > 100) return null;
      foreach (char c in id) { if (!(Char.IsLetterOrDigit(c) && c < 128) && c != '-' && c != '_') return null; }
      return id;
    }

    private static void WriteAtomic(string path, byte[] data) {
      string tmp = path + ".tmp";
      File.WriteAllBytes(tmp, data);
      if (File.Exists(path)) File.Delete(path);
      File.Move(tmp, path);
    }

    private byte[] TakeNext(out string id) {
      id = null;
      lock (gate) {
        string[] files = Directory.GetFiles(queueDir, "*.json");
        Array.Sort(files, StringComparer.Ordinal);
        foreach (string f in files) {
          string name = Path.GetFileName(f);
          string dest = Path.Combine(runningDir, name);
          try {
            if (File.Exists(dest)) File.Delete(dest);
            File.Move(f, dest);
            id = Path.GetFileNameWithoutExtension(name);
            return File.ReadAllBytes(dest);
          } catch (IOException) { }
        }
      }
      return null;
    }

    private void Serve(TcpClient client) {
      using (client) {
        try {
          client.ReceiveTimeout = 20000; client.SendTimeout = 60000;
          NetworkStream stream = client.GetStream();
          string request = ReadLine(stream);
          if (request == null) return;
          string[] first = request.Split(' ');
          if (first.Length < 2) return;
          string method = first[0].ToUpperInvariant();
          string path = first[1].Split('?')[0];
          int length = 0;
          for (int i = 0; i < 100; i++) {
            string line = ReadLine(stream);
            if (String.IsNullOrEmpty(line)) break;
            int colon = line.IndexOf(':');
            if (colon > 0 && line.Substring(0, colon).Trim().Equals("Content-Length", StringComparison.OrdinalIgnoreCase)) {
              Int32.TryParse(line.Substring(colon + 1).Trim(), out length);
            }
          }
          if (length < 0 || length > 64 * 1024 * 1024) { Send(stream, "413 Payload Too Large", "text/plain", new byte[0]); return; }
          byte[] body = new byte[length];
          int read = 0;
          while (read < length) { int n = stream.Read(body, read, length - read); if (n <= 0) break; read += n; }
          byte[] ok = Encoding.UTF8.GetBytes("{\"ok\":true}");
          if (method == "OPTIONS") { Send(stream, "204 No Content", "text/plain", new byte[0]); return; }
          if (method == "GET" && path == "/ping") { Send(stream, "200 OK", "application/json; charset=utf-8", ok); return; }
          if (method == "POST" && path == "/status") {
            WriteAtomic(statusFile, body);
            if (LastBeat == DateTime.MinValue || (DateTime.Now - LastBeat).TotalSeconds > 15) Events.Enqueue("Figma 插件已连接");
            LastBeat = DateTime.Now;
            Send(stream, "200 OK", "application/json; charset=utf-8", ok);
            return;
          }
          if (method == "GET" && path == "/next") {
            string id;
            byte[] job = TakeNext(out id);
            if (job == null) { Send(stream, "204 No Content", "text/plain", new byte[0]); return; }
            Events.Enqueue("已发给 Figma：" + id);
            Send(stream, "200 OK", "application/json; charset=utf-8", job);
            return;
          }
          if (method == "POST" && path.StartsWith("/result/")) {
            string id = SafeId(path.Substring(8));
            if (id == null) { Send(stream, "400 Bad Request", "text/plain", new byte[0]); return; }
            WriteAtomic(Path.Combine(resultsDir, id + ".json"), body);
            try { File.Delete(Path.Combine(runningDir, id + ".json")); } catch (IOException) { }
            Events.Enqueue("已完成：" + id);
            Send(stream, "200 OK", "application/json; charset=utf-8", ok);
            return;
          }
          Send(stream, "404 Not Found", "text/plain", Encoding.UTF8.GetBytes("not found"));
        } catch (IOException) { } catch (SocketException) { } catch (ObjectDisposedException) { } catch (UnauthorizedAccessException) { }
      }
    }
  }
}
'@
Add-Type -TypeDefinition $relayCode -Language CSharp
$server = New-Object W2fRelay.Server($PSScriptRoot)
try { $server.Start($Port) }
catch { Write-Host "端口 $Port 已被占用，可能中转已经在运行。" -ForegroundColor Yellow; exit 1 }
Write-Host ''
Write-Host 'Web2Figma · 本机中转已启动' -ForegroundColor Green
Write-Host "地址：http://localhost:$Port"
Write-Host '在 Figma 里运行「Web2Figma」插件并保持它打开。'
Write-Host '请保留这个窗口；关闭窗口或按 Ctrl+C 即可停止。'
Write-Host ''
try {
  while ($true) {
    $msg = $null
    while ($server.Events.TryDequeue([ref]$msg)) { Write-Host ((Get-Date -Format 'HH:mm:ss') + '  ' + $msg) }
    Start-Sleep -Milliseconds 300
  }
} finally { $server.Stop() }
