// Window capture helper for live comments: Windows.Graphics.Capture bound to one window,
// so the live window can be covered (not minimized). The interop approach follows the
// MIT-licensed cortico-world-live-comments extension by yangcy123456 (native/CaptureInterop.cs
// and WindowBridge.cs); this file keeps only what Concierge needs: list windows, validate a
// bound window, grab its client area and render a cropped/upscaled image for OCR.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Text;
using System.Threading;
using Windows.Foundation;
using Windows.Graphics.Capture;
using Windows.Graphics.DirectX;
using Windows.Graphics.DirectX.Direct3D11;
using Windows.Graphics.Imaging;
using Windows.Storage.Streams;

namespace LiveCapture {
  public class Info {
    public string hwnd; public int pid; public string title; public string processName;
    public string startTime; public int width; public int height; public int dpi;
    public bool minimized; public string windowClass;
  }
  public class PixelFrame { public byte[] pixels; public int width, height; }
  public class Rendered {
    public string data; public string mime; public int width; public int height; public double variance;
    public byte[] pixels;
  }
  public class Shot { public int width; public int height; public double variance; public string backend; }

  public static class CaptureInterop {
    [ComImport, Guid("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IGraphicsCaptureItemInterop {
      IntPtr CreateForWindow(IntPtr window, ref Guid iid);
      IntPtr CreateForMonitor(IntPtr monitor, ref Guid iid);
    }
    [DllImport("d3d11.dll")] static extern int D3D11CreateDevice(IntPtr adapter, int driver, IntPtr software, uint flags, IntPtr levels, uint count, uint sdk, out IntPtr device, out int level, out IntPtr context);
    [DllImport("d3d11.dll", ExactSpelling = true)] static extern int CreateDirect3D11DeviceFromDXGIDevice(IntPtr dxgi, out IntPtr device);

    public static GraphicsCaptureItem Item(Type runtimeType, long hwnd) {
      var factory = WindowsRuntimeMarshal.GetActivationFactory(runtimeType);
      var interop = (IGraphicsCaptureItemInterop)factory;
      var iid = new Guid("79C3F95B-31F7-4EC2-A464-632EF5D30760");
      IntPtr p = interop.CreateForWindow(new IntPtr(hwnd), ref iid);
      try { return (GraphicsCaptureItem)Marshal.GetObjectForIUnknown(p); } finally { Marshal.Release(p); }
    }
    // 设备只建一次，后续抓帧复用；每帧都 D3D11CreateDevice 太贵。
    static IDirect3DDevice sharedDevice;
    public static IDirect3DDevice Device() {
      if (sharedDevice != null) return sharedDevice;
      IntPtr device = IntPtr.Zero, context = IntPtr.Zero, dxgi = IntPtr.Zero, rt = IntPtr.Zero; int level;
      try {
        int hr = D3D11CreateDevice(IntPtr.Zero, 1, IntPtr.Zero, 0x20, IntPtr.Zero, 0, 7, out device, out level, out context);
        Marshal.ThrowExceptionForHR(hr);
        var iid = new Guid("54EC77FA-1377-44E6-8C32-88FD5F44C84C");
        Marshal.ThrowExceptionForHR(Marshal.QueryInterface(device, ref iid, out dxgi));
        Marshal.ThrowExceptionForHR(CreateDirect3D11DeviceFromDXGIDevice(dxgi, out rt));
        sharedDevice = (IDirect3DDevice)Marshal.GetObjectForIUnknown(rt);
        return sharedDevice;
      } finally {
        if (rt != IntPtr.Zero) Marshal.Release(rt); if (dxgi != IntPtr.Zero) Marshal.Release(dxgi);
        if (context != IntPtr.Zero) Marshal.Release(context); if (device != IntPtr.Zero) Marshal.Release(device);
      }
    }
    // 抓取会话按窗口复用：每 1.5 秒重建 FramePool/会话既慢又费资源。窗口换尺寸或会话失效时重建。
    sealed class CaptureState {
      public long hwnd; public int width, height;
      public Direct3D11CaptureFramePool pool;
      public GraphicsCaptureSession session;
    }
    static CaptureState sharedCapture;

    static void DisposeCapture() {
      var state = sharedCapture; sharedCapture = null;
      if (state == null) return;
      try { state.session.Dispose(); } catch { }
      try { state.pool.Dispose(); } catch { }
    }

    static CaptureState StartCapture(long hwnd, GraphicsCaptureItem item, Windows.Graphics.SizeInt32 size) {
      DisposeCapture();
      var pool = Direct3D11CaptureFramePool.CreateFreeThreaded(Device(), DirectXPixelFormat.B8G8R8A8UIntNormalized, 2, size);
      var session = pool.CreateCaptureSession(item);
      // Do not show the yellow capture border / cursor on every grab (Windows 11 22H2+).
      try { session.IsCursorCaptureEnabled = false; } catch { }
      try { session.IsBorderRequired = false; } catch { }
      session.StartCapture();
      var state = new CaptureState { hwnd = hwnd, width = (int)size.Width, height = (int)size.Height, pool = pool, session = session };
      sharedCapture = state;
      return state;
    }

    static PixelFrame ReadFrame(CaptureState state, int width, int height, int waitMs) {
      // 取最新一帧：先扔掉积压的旧帧（保留最新一张兜底，静态画面可能不再出新帧），再稍等新帧。
      Direct3D11CaptureFrame newest = null;
      for (int i = 0; i < 4; i++) {
        var stale = state.pool.TryGetNextFrame();
        if (stale == null) break;
        if (newest != null) newest.Dispose();
        newest = stale;
      }
      Direct3D11CaptureFrame frame = null;
      for (int n = 0; n < waitMs / 10; n++) { frame = state.pool.TryGetNextFrame(); if (frame != null) break; Thread.Sleep(10); }
      if (frame == null) frame = newest; else if (newest != null) newest.Dispose();
      if (frame == null) throw new Exception("CAPTURE_TIMEOUT: Windows did not return a frame for this window");
      using (frame) {
        if (frame.ContentSize.Width != width || frame.ContentSize.Height != height) throw new Exception("LAYOUT_CHANGED: window size changed while capturing");
        var copy = SoftwareBitmap.CreateCopyFromSurfaceAsync(frame.Surface);
        for (int n = 0; n < 500 && copy.Status == AsyncStatus.Started; n++) Thread.Sleep(20);
        if (copy.Status == AsyncStatus.Started) { copy.Cancel(); throw new Exception("CAPTURE_TIMEOUT: copying the capture frame timed out"); }
        using (var bitmap = copy.GetResults()) {
          var pixels = new byte[bitmap.PixelWidth * bitmap.PixelHeight * 4];
          var buffer = new Windows.Storage.Streams.Buffer((uint)pixels.Length); bitmap.CopyToBuffer(buffer);
          using (var reader = DataReader.FromBuffer(buffer)) reader.ReadBytes(pixels);
          return new PixelFrame { pixels = pixels, width = bitmap.PixelWidth, height = bitmap.PixelHeight };
        }
      }
    }

    public static PixelFrame Grab(long hwnd) {
      if (!GraphicsCaptureSession.IsSupported()) throw new Exception("WGC_UNAVAILABLE: Windows window capture is not available");
      var item = Item(typeof(GraphicsCaptureItem), hwnd); var size = item.Size;
      if (size.Width <= 0 || size.Height <= 0 || size.Width > 8192 || size.Height > 8192 || (long)size.Width * size.Height > 20000000) throw new Exception("CAPTURE_SIZE: invalid window capture size");
      var state = sharedCapture;
      bool reused = state != null && state.hwnd == hwnd && state.width == (int)size.Width && state.height == (int)size.Height;
      if (state == null || state.hwnd != hwnd || state.width != (int)size.Width || state.height != (int)size.Height) {
        state = StartCapture(hwnd, item, size);
      }
      try {
        // 新会话等第一帧最多 3 秒；复用的会话画面不变时 300ms 没新帧就用刚取到的最新帧兜底。
        return ReadFrame(state, (int)size.Width, (int)size.Height, reused ? 300 : 3000);
      } catch {
        // 会话失效（窗口重开/切分辨率/被系统回收）：丢掉缓存，重建一次再抓。
        var retryItem = Item(typeof(GraphicsCaptureItem), hwnd); var retrySize = retryItem.Size;
        if (retrySize.Width <= 0 || retrySize.Height <= 0 || retrySize.Width > 8192 || retrySize.Height > 8192 || (long)retrySize.Width * retrySize.Height > 20000000) throw;
        var fresh = StartCapture(hwnd, retryItem, retrySize);
        return ReadFrame(fresh, (int)retrySize.Width, (int)retrySize.Height, 3000);
      }
    }
  }

  public static class Bridge {
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr data);
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder b, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder b, int n);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out int pid);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref POINT p);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr ctx);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT rect, int size);
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int x, y; }

    static void Dpi() { SetThreadDpiAwarenessContext(new IntPtr(-4)); }
    static IntPtr Handle(string s) { long v; if (!long.TryParse(s, out v) || v <= 0) throw new Exception("WINDOW_STALE: invalid window handle"); return new IntPtr(v); }

    public static Info GetInfo(string handle) {
      Dpi(); IntPtr h = Handle(handle);
      if (!IsWindow(h) || !IsWindowVisible(h)) throw new Exception("WINDOW_STALE: window is closed or hidden");
      int pid; GetWindowThreadProcessId(h, out pid); RECT r; GetClientRect(h, out r);
      var p = Process.GetProcessById(pid); string start = "";
      try { start = p.StartTime.ToUniversalTime().Ticks.ToString(); } catch { }
      var b = new StringBuilder(2048); GetWindowText(h, b, b.Capacity);
      var className = new StringBuilder(256); GetClassName(h, className, className.Capacity);
      return new Info {
        hwnd = handle, pid = pid, title = b.ToString(), processName = p.ProcessName, startTime = start,
        width = r.right - r.left, height = r.bottom - r.top, dpi = (int)GetDpiForWindow(h),
        minimized = IsIconic(h), windowClass = className.ToString()
      };
    }
    public static Info[] Windows() {
      Dpi(); var rows = new List<Info>();
      EnumWindows(delegate(IntPtr h, IntPtr _) {
        try {
          var i = GetInfo(h.ToInt64().ToString());
          if (i.title.Length > 0 && i.width >= 100 && i.height >= 80) rows.Add(i);
        } catch { }
        return true;
      }, IntPtr.Zero);
      return rows.ToArray();
    }
    public static Info Validate(string h, int pid, string name, string start) {
      var i = GetInfo(h);
      if (start == "") throw new Exception("WINDOW_IDENTITY: cannot verify the window process identity");
      if (i.pid != pid || i.processName != name || i.startTime != start) throw new Exception("WINDOW_STALE: window changed, bind it again");
      if (i.minimized || i.width < 100 || i.height < 80) throw new Exception("WINDOW_MINIMIZED: restore the live window first");
      if (i.width > 8192 || i.height > 8192 || (long)i.width * i.height > 20000000) throw new Exception("WINDOW_SIZE: window is too large");
      return i;
    }
    public static Rendered Render(string h, int pid, string name, string start, byte[] pixels, int width, int height, double x, double y, double w, double ht, bool full, bool encode, bool wantPixels) {
      Dpi(); var i = Validate(h, pid, name, start);
      if (width <= 0 || height <= 0 || width > 8192 || height > 8192 || (long)width * height > 20000000 || pixels.LongLength != (long)width * height * 4) throw new Exception("CAPTURE_SIZE: invalid capture frame");
      if (x < 0 || y < 0 || w <= 0 || ht <= 0 || x + w > 1.00001 || y + ht > 1.00001) throw new Exception("REGION: invalid crop region");
      RECT bounds;
      // DWMWA_EXTENDED_FRAME_BOUNDS = 9: the grabbed frame covers window bounds; the client area sits inside it.
      if (DwmGetWindowAttribute(Handle(h), 9, out bounds, Marshal.SizeOf(typeof(RECT))) != 0 || Math.Abs(bounds.right - bounds.left - width) > 1 || Math.Abs(bounds.bottom - bounds.top - height) > 1) throw new Exception("LAYOUT_CHANGED: cannot match the captured frame to the window bounds");
      var origin = new POINT(); ClientToScreen(Handle(h), ref origin);
      int left = origin.x - bounds.left, top = origin.y - bounds.top;
      if (left < 0 || top < 0 || left + i.width > width || top + i.height > height) throw new Exception("LAYOUT_CHANGED: client area does not fit the captured frame");
      using (var frame = new Bitmap(width, height, PixelFormat.Format32bppArgb)) {
        var data = frame.LockBits(new Rectangle(0, 0, width, height), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
        try {
          for (int row = 0; row < height; row++) Marshal.Copy(pixels, row * width * 4, IntPtr.Add(data.Scan0, row * data.Stride), width * 4);
        } finally { frame.UnlockBits(data); }
        using (var client = frame.Clone(new Rectangle(left, top, i.width, i.height), PixelFormat.Format32bppArgb)) {
          var rect = full ? new Rectangle(0, 0, i.width, i.height) : new Rectangle((int)(x * i.width), (int)(y * i.height), Math.Max(1, (int)(w * i.width)), Math.Max(1, (int)(ht * i.height)));
          rect.Intersect(new Rectangle(0, 0, i.width, i.height));
          double scale = full ? Math.Min(1, 1600.0 / rect.Width) : Math.Min(2, Math.Min(2400.0 / rect.Width, 2400.0 / rect.Height));
          int outW = Math.Max(1, (int)(rect.Width * scale)), outH = Math.Max(1, (int)(rect.Height * scale));
          using (var crop = new Bitmap(outW, outH, PixelFormat.Format32bppRgb)) {
            using (var g = Graphics.FromImage(crop)) {
              g.Clear(Color.White);
              g.InterpolationMode = InterpolationMode.HighQualityBicubic;
              g.DrawImage(client, new Rectangle(0, 0, outW, outH), rect, GraphicsUnit.Pixel);
            }
            // 一次 LockBits 拿像素：算亮度方差（采样），需要 OCR 时再拷一份紧凑的 BGRA，不再绕 PNG/base64。
            var bd = crop.LockBits(new Rectangle(0, 0, outW, outH), ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
            byte[] raw = null;
            string encoded = null, mime = null;
            try {
              int stride = bd.Stride;
              byte[] buffer = new byte[stride * outH];
              Marshal.Copy(bd.Scan0, buffer, 0, buffer.Length);
              if (wantPixels) {
                raw = new byte[outW * outH * 4];
                for (int row = 0; row < outH; row++) System.Buffer.BlockCopy(buffer, row * stride, raw, row * outW * 4, outW * 4);
              }
              double sum = 0, sq = 0; int count = 0;
              int stepY = Math.Max(1, outH / 60), stepX = Math.Max(1, outW / 80);
              for (int yy = 0; yy < outH; yy += stepY)
                for (int xx = 0; xx < outW; xx += stepX) {
                  int off = yy * stride + xx * 4;
                  double v = (buffer[off] + buffer[off + 1] + buffer[off + 2]) / 3.0; sum += v; sq += v * v; count++;
                }
              double variance = count > 0 ? sq / count - (sum / count) * (sum / count) : 0;
              if (variance < 0.3) throw new Exception("CAPTURE_BLANK: window capture is blank; restore the window or check its rendering mode");
              if (encode) {
                using (var ms = new MemoryStream()) {
                  if (full) {
                    var encoder = ImageCodecInfo.GetImageEncoders()[1]; // JPEG
                    var ep = new EncoderParameters(1);
                    ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 82L);
                    crop.Save(ms, encoder, ep); mime = "image/jpeg";
                  } else {
                    crop.Save(ms, ImageFormat.Png); mime = "image/png";
                  }
                  encoded = Convert.ToBase64String(ms.ToArray());
                }
              }
              return new Rendered { data = encoded, mime = mime, width = outW, height = outH, variance = variance, pixels = raw };
            } finally {
              crop.UnlockBits(bd);
            }
          }
        }
      }
    }
    /** 把紧凑的 BGRA 像素直接包成 SoftwareBitmap（给 OCR 用，不经过 PNG/base64）。 */
    public static SoftwareBitmap ToSoftwareBitmap(byte[] pixels, int width, int height) {
      using (var writer = new DataWriter()) {
        writer.WriteBytes(pixels);
        var buffer = writer.DetachBuffer();
        return SoftwareBitmap.CreateCopyFromBuffer(buffer, BitmapPixelFormat.Bgra8, width, height);
      }
    }
  }
}
