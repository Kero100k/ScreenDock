using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Runtime.InteropServices;

internal sealed class TrayApplicationContext : ApplicationContext
{
    private const string CompanionUrl = "http://127.0.0.1:8765";
    private readonly string baseDirectory;
    private readonly string logPath;
    private readonly string shutdownToken;
    private readonly object logLock = new object();
    private readonly NotifyIcon trayIcon;
    private readonly ToolStripMenuItem statusItem;
    private readonly ToolStripMenuItem restartItem;
    private readonly ToolStripMenuItem exitItem;
    private readonly System.Windows.Forms.Timer statusTimer;
    private Process companionProcess;
    private bool checkingStatus;
    private bool stopping;

    public TrayApplicationContext()
    {
        baseDirectory = AppDomain.CurrentDomain.BaseDirectory;
        logPath = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "LinkDeck",
            "LinkDeck.log"
        );
        shutdownToken = CreateShutdownToken();

        var menu = new ContextMenuStrip();
        statusItem = new ToolStripMenuItem("Starting LinkDeck…") { Enabled = false };
        restartItem = new ToolStripMenuItem("Restart companion");
        var logItem = new ToolStripMenuItem("Open log");
        exitItem = new ToolStripMenuItem("Exit LinkDeck");
        restartItem.Click += RestartClicked;
        logItem.Click += OpenLogClicked;
        exitItem.Click += ExitClicked;
        menu.Items.Add(statusItem);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(restartItem);
        menu.Items.Add(logItem);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(exitItem);

        trayIcon = new NotifyIcon
        {
            ContextMenuStrip = menu,
            Icon = CreateTrayIcon(),
            Text = "LinkDeck: starting",
            Visible = true,
        };
        trayIcon.DoubleClick += TrayIconDoubleClick;

        statusTimer = new System.Windows.Forms.Timer { Interval = 2000 };
        statusTimer.Tick += StatusTimerTick;

        StartCompanion();
        statusTimer.Start();
    }

    private static string CreateShutdownToken()
    {
        var bytes = new byte[32];
        using (var generator = new RNGCryptoServiceProvider())
        {
            generator.GetBytes(bytes);
        }
        return BitConverter.ToString(bytes).Replace("-", "");
    }

    private static Icon CreateTrayIcon()
    {
        using (var bitmap = new Bitmap(32, 32))
        using (var graphics = Graphics.FromImage(bitmap))
        using (var background = new SolidBrush(Color.FromArgb(22, 32, 25)))
        using (var foreground = new SolidBrush(Color.FromArgb(177, 235, 113)))
        using (var font = new Font("Segoe UI", 19, FontStyle.Bold, GraphicsUnit.Pixel))
        {
            graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            graphics.Clear(Color.Transparent);
            graphics.FillEllipse(background, 1, 1, 30, 30);
            graphics.DrawString("L", font, foreground, 6, 3);

            var handle = bitmap.GetHicon();
            try
            {
                return (Icon)Icon.FromHandle(handle).Clone();
            }
            finally
            {
                DestroyIcon(handle);
            }
        }
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool DestroyIcon(IntPtr handle);

    private void StartCompanion()
    {
        if (IsCompanionRunning())
        {
            SetStatus("LinkDeck is already running");
            return;
        }

        var nodePath = Path.Combine(baseDirectory, "node.exe");
        var companionPath = Path.Combine(baseDirectory, "companion.js");
        var adbPath = Path.Combine(baseDirectory, "adb.exe");
        if (!File.Exists(nodePath) || !File.Exists(companionPath) || !File.Exists(adbPath))
        {
            SetStatus("Missing LinkDeck runtime files");
            ShowNotice(
                "LinkDeck files are missing. Extract the complete LinkDeck PC package before launching it."
            );
            return;
        }

        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(logPath));
            var startInfo = new ProcessStartInfo
            {
                Arguments = QuoteArgument(companionPath),
                CreateNoWindow = true,
                FileName = nodePath,
                RedirectStandardError = true,
                RedirectStandardOutput = true,
                UseShellExecute = false,
                WorkingDirectory = baseDirectory,
                WindowStyle = ProcessWindowStyle.Hidden,
            };
            startInfo.EnvironmentVariables["ANDROID_PLATFORM_TOOLS"] = baseDirectory;
            startInfo.EnvironmentVariables["LINKDECK_SHUTDOWN_TOKEN"] = shutdownToken;

            var process = new Process { StartInfo = startInfo };
            process.OutputDataReceived += CompanionOutputReceived;
            process.ErrorDataReceived += CompanionOutputReceived;
            if (!process.Start())
            {
                throw new InvalidOperationException("Windows could not start the LinkDeck companion.");
            }
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            companionProcess = process;
            SetStatus("Starting the USB companion");
        }
        catch (Exception error)
        {
            AppendLog("Could not start the companion: " + error.Message);
            SetStatus("Could not start companion");
            ShowNotice("LinkDeck could not start. Open the log from the tray menu for details.");
        }
    }

    private static string QuoteArgument(string value)
    {
        return "\"" + value.Replace("\"", "\\\"") + "\"";
    }

    private void CompanionOutputReceived(object sender, DataReceivedEventArgs args)
    {
        if (!String.IsNullOrEmpty(args.Data))
        {
            AppendLog(args.Data);
        }
    }

    private void AppendLog(string message)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(logPath));
            lock (logLock)
            {
                File.AppendAllText(
                    logPath,
                    DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss ") + message + Environment.NewLine,
                    Encoding.UTF8
                );
            }
        }
        catch (IOException error)
        {
            Trace.WriteLine("Could not write the LinkDeck log: " + error.Message);
        }
        catch (UnauthorizedAccessException error)
        {
            Trace.WriteLine("Could not write the LinkDeck log: " + error.Message);
        }
    }

    private bool IsCompanionRunning()
    {
        if (companionProcess == null)
        {
            return false;
        }
        try
        {
            return !companionProcess.HasExited;
        }
        catch (InvalidOperationException)
        {
            return false;
        }
    }

    private async void StatusTimerTick(object sender, EventArgs args)
    {
        if (checkingStatus || stopping)
        {
            return;
        }

        checkingStatus = true;
        try
        {
            var request = (HttpWebRequest)WebRequest.Create(CompanionUrl + "/api/status");
            request.Timeout = 1200;
            using (var response = (HttpWebResponse)await request.GetResponseAsync())
            using (var reader = new StreamReader(response.GetResponseStream()))
            {
                var body = await reader.ReadToEndAsync();
                SetStatus(
                    body.IndexOf("\"connected\":true", StringComparison.OrdinalIgnoreCase) >= 0
                        ? "Connected over USB"
                        : "Waiting for phone over USB"
                );
            }
        }
        catch (WebException)
        {
            SetStatus(IsCompanionRunning() ? "Waiting for phone over USB" : "Companion stopped");
        }
        finally
        {
            checkingStatus = false;
        }
    }

    private void SetStatus(string status)
    {
        statusItem.Text = status;
        trayIcon.Text = status.Length > 63 ? status.Substring(0, 63) : status;
    }

    private void ShowNotice(string message)
    {
        trayIcon.BalloonTipTitle = "LinkDeck";
        trayIcon.BalloonTipText = message;
        trayIcon.BalloonTipIcon = ToolTipIcon.Warning;
        trayIcon.ShowBalloonTip(5000);
    }

    private void TrayIconDoubleClick(object sender, EventArgs args)
    {
        MessageBox.Show(statusItem.Text, "LinkDeck", MessageBoxButtons.OK, MessageBoxIcon.Information);
    }

    private async void RestartClicked(object sender, EventArgs args)
    {
        restartItem.Enabled = false;
        SetStatus("Restarting companion");
        try
        {
            await StopCompanionAsync();
            StartCompanion();
        }
        catch (Exception error)
        {
            AppendLog("Could not restart the companion: " + error.Message);
            SetStatus("Could not restart companion");
            ShowNotice("LinkDeck could not restart. Open the log from the tray menu for details.");
        }
        finally
        {
            restartItem.Enabled = true;
        }
    }

    private void OpenLogClicked(object sender, EventArgs args)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(logPath));
            if (!File.Exists(logPath))
            {
                File.WriteAllText(logPath, "LinkDeck log" + Environment.NewLine, Encoding.UTF8);
            }
            Process.Start("notepad.exe", QuoteArgument(logPath));
        }
        catch (Exception error)
        {
            AppendLog("Could not open the LinkDeck log: " + error.Message);
            ShowNotice("Could not open the LinkDeck log.");
        }
    }

    private async void ExitClicked(object sender, EventArgs args)
    {
        stopping = true;
        restartItem.Enabled = false;
        exitItem.Enabled = false;
        SetStatus("Stopping LinkDeck");
        try
        {
            await StopCompanionAsync();
        }
        catch (Exception error)
        {
            AppendLog("Could not stop the companion cleanly: " + error.Message);
        }
        finally
        {
            ExitThread();
        }
    }

    private async Task StopCompanionAsync()
    {
        var process = companionProcess;
        if (process == null)
        {
            return;
        }

        if (IsCompanionRunning())
        {
            try
            {
                var request = (HttpWebRequest)WebRequest.Create(CompanionUrl + "/api/shutdown");
                request.Method = "POST";
                request.Headers["X-LinkDeck-Shutdown-Token"] = shutdownToken;
                request.Timeout = 1500;
                request.ContentLength = 0;
                using (var response = (HttpWebResponse)await request.GetResponseAsync())
                {
                    if (response.StatusCode != HttpStatusCode.OK)
                    {
                        AppendLog("Companion shutdown returned " + (int)response.StatusCode + ".");
                    }
                }
            }
            catch (WebException error)
            {
                AppendLog("Graceful companion shutdown failed: " + error.Message);
            }
        }

        var exited = process.HasExited || await Task.Run(() => process.WaitForExit(3000));
        if (!exited)
        {
            AppendLog("Companion did not stop in time; closing its process.");
            process.Kill();
            await Task.Run(() => process.WaitForExit(2000));
        }
        process.Dispose();
        companionProcess = null;
    }

    protected override void ExitThreadCore()
    {
        statusTimer.Stop();
        statusTimer.Dispose();
        if (trayIcon.Visible)
        {
            trayIcon.Visible = false;
            trayIcon.Dispose();
        }
        base.ExitThreadCore();
    }
}

internal static class LinkDeckTray
{
    [STAThread]
    private static void Main()
    {
        bool created;
        using (new System.Threading.Mutex(true, "Local\\LinkDeckTray", out created))
        {
            if (!created)
            {
                return;
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new TrayApplicationContext());
        }
    }
}
