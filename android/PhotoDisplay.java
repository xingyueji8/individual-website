package cn.com.xingyueji.reader;

import android.app.Activity;
import android.app.Application;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import android.net.Uri;

/** The override belongs only to the currently resumed reader window. */
public final class PhotoDisplay extends Application implements Application.ActivityLifecycleCallbacks {
    private Window window;
    private float previous;
    private boolean raised;

    @Override public void onCreate() {
        super.onCreate();
        registerActivityLifecycleCallbacks(this);
    }

    void highlight(boolean enable) {
        if (window == null || raised == enable) return;
        WindowManager.LayoutParams params = window.getAttributes();
        if (enable) {
            previous = params.screenBrightness;
            float current = previous;
            if (current < 0) {
                current = Settings.System.getInt(getContentResolver(),
                        Settings.System.SCREEN_BRIGHTNESS, 160) / 255f;
            }
            params.screenBrightness = Math.min(1f, current + 0.15f);
        } else {
            params.screenBrightness = previous;
        }
        window.setAttributes(params);
        raised = enable;
    }

    void title(WebView web, String title) {
        if (window == null || !web.isAttachedToWindow()) return;
        String url = web.getUrl();
        highlight(url != null && url.startsWith("https://xingyueji.com.cn/") && "星月集 · HDR".equals(title));
    }

    void install(View view) {
        if (view instanceof WebView) {
            WebView web = (WebView) view;
            WebChromeClient original = web.getWebChromeClient();
            if (original == null) return;
            if (!(original instanceof PhotoClient)) web.setWebChromeClient(new PhotoClient(this, original));
            title(web, web.getTitle());
        } else if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) view;
            for (int i = 0; i < group.getChildCount(); i++) install(group.getChildAt(i));
        }
    }

    @Override public void onActivityResumed(Activity activity) {
        window = activity.getWindow();
        install(window.getDecorView());
    }
    @Override public void onActivityPaused(Activity activity) {
        if (window != activity.getWindow()) return;
        highlight(false);
        window = null;
    }
    public void onActivityCreated(Activity activity, Bundle state) {}
    public void onActivityStarted(Activity activity) {}
    public void onActivityStopped(Activity activity) {}
    public void onActivitySaveInstanceState(Activity activity, Bundle outState) {}
    public void onActivityDestroyed(Activity activity) {}
}

final class PhotoClient extends WebChromeClient {
    private final PhotoDisplay owner;
    private final WebChromeClient original;
    PhotoClient(PhotoDisplay owner, WebChromeClient original) {
        this.owner = owner;
        this.original = original;
    }
    @Override public void onReceivedTitle(WebView web, String title) {
        owner.title(web, title);
        original.onReceivedTitle(web, title);
    }
    @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
        return original.onShowFileChooser(view, callback, params);
    }
}
