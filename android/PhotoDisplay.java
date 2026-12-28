package cn.com.xingyueji.reader;

import android.app.Activity;
import android.app.Application;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebView;

/** Applies only to the active WebView window. Never changes system settings. */
public final class PhotoDisplay extends Application implements Application.ActivityLifecycleCallbacks {
    private Window active;
    private float previous;
    private boolean raised;

    @Override public void onCreate() {
        super.onCreate();
        registerActivityLifecycleCallbacks(this);
    }

    private void highlight(boolean enable) {
        if (active == null || raised == enable) return;
        WindowManager.LayoutParams params = active.getAttributes();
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
        active.setAttributes(params);
        raised = enable;
    }

    private boolean isHighlight(WebView web, String title) {
        if (web.getContext() != active.getContext() && web.getRootView() != active.getDecorView()) return false;
        String uri = web.getUrl();
        return uri != null && uri.startsWith("https://xingyueji.com.cn/") && "星月集 · HDR".equals(title);
    }

    private final class PhotoClient extends WebChromeClient {
        private final WebChromeClient original;

        PhotoClient(WebChromeClient original) { this.original = original; }

        @Override public void onReceivedTitle(WebView view, String title) {
            if (active != null && view.isAttachedToWindow()) highlight(isHighlight(view, title));
            original.onReceivedTitle(view, title);
        }

        @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            // Keep the activity's existing result handler, including multi-selection.
            return original.onShowFileChooser(view, callback, new FileChooserParams() {
                public int getMode() { return params.getMode(); }
                public String[] getAcceptTypes() { return params.getAcceptTypes(); }
                public boolean isCaptureEnabled() { return params.isCaptureEnabled(); }
                public CharSequence getTitle() { return params.getTitle(); }
                public String getFilenameHint() { return params.getFilenameHint(); }
                public Intent createIntent() {
                    String[] types = getAcceptTypes();
                    boolean images = types.length == 1 && "image/*".equals(types[0]);
                    boolean files = types.length == 0 || types.length == 1 &&
                            (types[0].isEmpty() || "*/*".equals(types[0]));
                    if ((!images && !files) || isCaptureEnabled()) return params.createIntent();
                    Intent pick = new Intent(images ? Intent.ACTION_GET_CONTENT : Intent.ACTION_OPEN_DOCUMENT);
                    pick.addCategory(Intent.CATEGORY_OPENABLE);
                    pick.setType(images ? "image/*" : "*/*");
                    pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, getMode() == MODE_OPEN_MULTIPLE);
                    if (pick.resolveActivity(getPackageManager()) == null) return params.createIntent();
                    return images ? Intent.createChooser(pick, "选择相册或图库") : pick;
                }
            });
        }
    }

    private void install(View view) {
        if (view instanceof WebView) {
            WebView web = (WebView) view;
            WebChromeClient client = web.getWebChromeClient();
            if (client != null && !(client instanceof PhotoClient)) web.setWebChromeClient(new PhotoClient(client));
            if (isHighlight(web, web.getTitle())) highlight(true);
        } else if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) view;
            for (int i = 0; i < group.getChildCount(); i++) install(group.getChildAt(i));
        }
    }

    @Override public void onActivityResumed(Activity activity) {
        active = activity.getWindow();
        install(active.getDecorView());
    }
    @Override public void onActivityPaused(Activity activity) {
        if (active != activity.getWindow()) return;
        highlight(false);
        active = null;
    }
    public void onActivityCreated(Activity activity, Bundle state) {}
    public void onActivityStarted(Activity activity) {}
    public void onActivityStopped(Activity activity) {}
    public void onActivitySaveInstanceState(Activity activity, Bundle outState) {}
    public void onActivityDestroyed(Activity activity) {}
}
