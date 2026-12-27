package app.openframe.cinema;

import android.annotation.SuppressLint;
import android.app.DownloadManager;
import android.app.PictureInPictureParams;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.util.Rational;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.annotation.NonNull;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.BridgeWebViewClient;
import com.google.android.gms.ads.AdError;
import com.google.android.gms.ads.AdListener;
import com.google.android.gms.ads.AdRequest;
import com.google.android.gms.ads.AdSize;
import com.google.android.gms.ads.AdView;
import com.google.android.gms.ads.FullScreenContentCallback;
import com.google.android.gms.ads.LoadAdError;
import com.google.android.gms.ads.MobileAds;
import com.google.android.gms.ads.appopen.AppOpenAd;
import com.google.android.gms.ads.appopen.AppOpenAd.AppOpenAdLoadCallback;
import com.google.android.gms.ads.interstitial.InterstitialAd;
import com.google.android.gms.ads.interstitial.InterstitialAdLoadCallback;
import com.google.android.gms.ads.rewarded.RewardedAd;
import com.google.android.gms.ads.rewarded.RewardedAdLoadCallback;
import java.io.BufferedInputStream;
import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {

    private static final String MOBILE_CHROME_UA =
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36";
    private static final String DM_DESKTOP_UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

    private View customFullscreenView = null;
    private WebChromeClient.CustomViewCallback customViewCallback = null;
    private long lastRootBackPressMs = 0L;

    // Native Full-YouTube Docked WebView Engine (Zero Iframe)
    private FrameLayout ytOverlayContainer = null;
    private WebView ytWebView = null;
    private TextView ytFloatingBackBtn = null;
    private boolean ytActive = false;
    private boolean ytLoginMode = false;
    private boolean ytBrowserMode = false;
    private boolean ytFillCover = false;
    private String currentYoutubeVideoId = "";
    private volatile boolean activePlaybackForPip = false;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private volatile String pendingDeepLink = null;
    private String lastHandledDeepLink = "";
    private long lastHandledDeepLinkMs = 0L;

    // Built-in Local Direct Stream & HLS Proxy Server (127.0.0.1) so Bigg Boss Direct HLS works offline from cloud proxy
    private ServerSocket localProxySocket = null;
    private int localProxyPort = 0;
    private ExecutorService localProxyPool = null;
    private final Map<String, DmCacheEntry> dmHlsCache = new HashMap<>();

    // Built-in In-App OTA Bundle Updater (Updates UI/Features/TV/Code inside APK with ZERO reinstall)
    private static final int BUNDLED_APP_BUILD_NUMBER = 346;
    private static final String OTA_PREFS_NAME = "CinePulseOtaPrefs";
    private static final String OTA_KEY_BUILD = "ota_build_number";
    private static final String OTA_KEY_VERSION = "ota_version";
    private static final String OTA_KEY_APK_UPDATE_TIME = "ota_apk_update_time";
    private ExecutorService otaExecutor = null;
    private volatile boolean otaDownloading = false;
    private volatile boolean pendingWebViewCacheClear = false;

    // Native Google AdMob Engine (App Open + Interstitial + Rewarded Video)
    // Official Google Test IDs are ALWAYS used in debug/development builds;
    // Live CinePulse Ad Unit IDs are ONLY used in signed release/production builds.
    private static final String TEST_ADMOB_APP_OPEN_ID = "ca-app-pub-3940256099942544/9257395921";
    private static final String TEST_ADMOB_INTERSTITIAL_ID = "ca-app-pub-3940256099942544/1033173712";
    private static final String TEST_ADMOB_REWARDED_ID = "ca-app-pub-3940256099942544/5224354917";
    private static final String TEST_ADMOB_BANNER_ID = "ca-app-pub-3940256099942544/6300978111";

    private static final String LIVE_ADMOB_INTERSTITIAL_ID = "ca-app-pub-8931115059091732/1178855189";
    private static final String LIVE_ADMOB_REWARDED_ID = "ca-app-pub-8931115059091732/2150668849";

    private static final long ADMOB_INTERSTITIAL_COOLDOWN_MS = 3_000L;
    private static final long ADMOB_APP_OPEN_COOLDOWN_MS = 15 * 60 * 1000L;
    private static final long ADMOB_APP_OPEN_MAX_AGE_MS = 4 * 60 * 60 * 1000L;
    private static final long ADMOB_PENDING_SHOW_TIMEOUT_MS = 8_000L;
    private static final int ADMOB_MAX_RETRY_ATTEMPTS = 8;

    private volatile String admobAppOpenUnitId = "";
    private volatile String admobInterstitialUnitId = LIVE_ADMOB_INTERSTITIAL_ID;
    private volatile String admobRewardedUnitId = LIVE_ADMOB_REWARDED_ID;
    private volatile String admobBannerUnitId = "";
    private volatile String admobStatusText = "Initializing AdMob SDK...";
    private volatile String admobRewardedStatusText = "Initializing Rewarded Video...";
    private volatile String admobAppOpenStatusText = "App Open idle";

    // Inline 16:9 In-Player AdMob Banner Overlay (video-ad style, strictly inside player box — never full-screen)
    private FrameLayout inlineAdOverlayContainer = null;
    private FrameLayout inlineAdSlotContainer = null;
    private FrameLayout inlineAdCardFrame = null;
    private AdView inlineAdView = null;
    private TextView inlineAdLoadingView = null;
    private TextView inlineAdBadgeView = null;
    private TextView inlineAdTimerView = null;
    private Button inlineAdSkipBtn = null;
    private ProgressBar inlineAdProgressBar = null;
    private boolean inlineAdShowing = false;
    private boolean inlineAdLoaded = false;
    private long inlineAdStartMs = 0L;
    private int inlineAdElapsedSec = 0;
    private int inlineAdDurationSec = 10;
    private int inlineAdSkipAfterSec = 5;
    private int inlineAdIndex = 1;
    private int inlineAdTotal = 2;
    private final Runnable inlineAdProgressRunnable = new Runnable() {
        @Override
        public void run() {
            if (!inlineAdShowing || !inlineAdLoaded) return;
            long totalMs = Math.max(1_000L, inlineAdDurationSec * 1_000L);
            long elapsedMs = Math.max(0L, System.currentTimeMillis() - inlineAdStartMs);
            if (inlineAdProgressBar != null) {
                int progress = (int) Math.min(1000L, (elapsedMs * 1000L) / totalMs);
                inlineAdProgressBar.setProgress(progress);
            }
            if (elapsedMs < totalMs) {
                mainHandler.postDelayed(this, 80L);
            }
        }
    };
    private final Runnable inlineAdTickRunnable = new Runnable() {
        @Override
        public void run() {
            if (!inlineAdShowing) return;
            inlineAdElapsedSec += 1;
            updateInlineAdHud();
            if (inlineAdElapsedSec >= inlineAdDurationSec) {
                finishInlineBannerAd(true);
                return;
            }
            mainHandler.postDelayed(this, 1_000L);
        }
    };

    private AppOpenAd admobAppOpenAd = null;
    private InterstitialAd admobInterstitialAd = null;
    private RewardedAd admobRewardedAd = null;

    private boolean admobAppOpenLoading = false;
    private boolean admobLoading = false;
    private boolean admobRewardedLoading = false;
    private boolean isAnyFullscreenAdShowing = false;
    private boolean pendingShowInterstitial = false;
    private boolean appWentToBackground = false;
    private boolean hasShownInitialAppOpen = false;
    private boolean admobSdkInitialized = false;

    private int admobAppOpenRetryCount = 0;
    private int admobRetryCount = 0;
    private int admobRewardedRetryCount = 0;

    private long admobAppOpenLoadTimeMs = 0L;
    private long lastAdmobAppOpenShownMs = 0L;
    private long lastAdmobShownMs = 0L;

    private final Runnable pendingInterstitialTimeoutRunnable = () -> {
        if (pendingShowInterstitial) {
            pendingShowInterstitial = false;
            notifyAdmobClosedToJs(false);
        }
    };

    private static class DmCacheEntry {
        final String masterUrl;
        final String cookieHeader;
        final long expiresAt;

        DmCacheEntry(String masterUrl, String cookieHeader, long expiresAt) {
            this.masterUrl = masterUrl;
            this.cookieHeader = cookieHeader;
            this.expiresAt = expiresAt;
        }
    }

    private static final Set<String> AD_DOMAINS = new HashSet<>(Arrays.asList(
        "doubleclick.net",
        "googlesyndication.com",
        "googleadservices.com",
        "adservice.google.com",
        "pagead2.googlesyndication.com",
        "tpc.googlesyndication.com",
        "google-analytics.com",
        "googletagmanager.com",
        "googletagservices.com",
        "adnxs.com",
        "pubmatic.com",
        "rubiconproject.com",
        "openx.net",
        "criteo.com",
        "criteo.net",
        "taboola.com",
        "outbrain.com",
        "mgid.com",
        "revcontent.com",
        "amazon-adsystem.com",
        "scorecardresearch.com",
        "quantserve.com",
        "connect.facebook.net",
        "ads-twitter.com",
        "popads.net",
        "popcash.net",
        "propellerads.com",
        "exoclick.com",
        "juicyads.com",
        "adsterra.com",
        "adhigh.net",
        "clickadu.com",
        "hilltopads.net",
        "a-ads.com",
        "trafficjunky.net",
        "applovin.com",
        "ironsrc.com",
        "unityads.unity3d.com",
        "adcolony.com",
        "chartboost.com",
        "vungle.com",
        "smartadserver.com",
        "bidswitch.net",
        "casalemedia.com",
        "demdex.net",
        "krxd.net",
        "moatads.com",
        "serving-sys.com",
        "ads.yahoo.com",
        "ads.dailymotion.com",
        "adserver.com",
        "adroll.com",
        "zedo.com",
        "adform.net",
        "yieldmo.com",
        "sharethrough.com",
        "33across.com",
        "triplelift.com",
        "indexww.com",
        "spotxchange.com",
        "lijit.com",
        "bidtellect.com",
        "adtechus.com",
        "advertising.com",
        "springserve.com",
        "aniview.com",
        "lkqd.net",
        "monetag.com",
        "highperformanceformat.com",
        "profitablegatecpm.com",
        "profitableratecpm.com",
        "onclicka.com",
        "onclickperformance.com",
        "ad-maven.com",
        "admaven.com",
        "popunder.net",
        "popmyads.com",
        "galaksion.com",
        "evadav.com",
        "pushground.com",
        "richads.com",
        "bidvertiser.com",
        "propellerclick.com",
        "outpush.com",
        "adskeeper.com",
        "realsrv.com",
        "tsyndicate.com",
        "magsrv.com",
        "exosrv.com",
        "twinrdsrv.com"
    ));

    private static boolean isBlockedAdUrl(Uri uri) {
        if (uri == null) return false;
        String host = uri.getHost();
        if (host == null) return false;
        String lowerHost = host.toLowerCase(Locale.ROOT);

        for (String blocked : AD_DOMAINS) {
            if (lowerHost.equals(blocked) || lowerHost.endsWith("." + blocked)) {
                return true;
            }
        }

        String lowerUrl = uri.toString().toLowerCase(Locale.ROOT);
        if (lowerHost.endsWith("youtube.com") || lowerHost.endsWith("youtube-nocookie.com")) {
            return lowerUrl.contains("/pagead/") ||
                lowerUrl.contains("/api/stats/ads") ||
                lowerUrl.contains("/ptracking") ||
                lowerUrl.contains("get_midroll_info") ||
                lowerUrl.contains("doubleclick");
        }
        return lowerUrl.contains("/ads/vast") ||
            lowerUrl.contains("/vast.xml") ||
            lowerUrl.contains("/popunder") ||
            lowerUrl.contains("ad_break");
    }

    private static boolean isAllowedOwnVastUrl(Uri uri) {
        if (uri == null) return false;
        String host = uri.getHost();
        if (host == null) return false;
        String lowerHost = host.toLowerCase(Locale.ROOT);
        String lowerUrl = uri.toString().toLowerCase(Locale.ROOT);
        if (lowerHost.equals("inmobi.com") || lowerHost.endsWith(".inmobi.com")) {
            return true;
        }
        if (lowerUrl.contains("/api/ads/inmobi/vast") || lowerUrl.contains("/api/ads/vast")) {
            return true;
        }
        if (lowerHost.equals("pubads.g.doubleclick.net") &&
            (lowerUrl.contains("/gampad/ads") || lowerUrl.contains("/pagead/interaction"))) {
            return true;
        }
        return lowerHost.equals("securepubads.g.doubleclick.net") &&
            lowerUrl.contains("/pcs/view");
    }

    private static WebResourceResponse emptyBlockedResponse(Uri uri) {
        String path = uri.getPath() != null ? uri.getPath().toLowerCase(Locale.ROOT) : "";
        String mime = path.endsWith(".js") ? "application/javascript" : "text/plain";
        return new WebResourceResponse(mime, "utf-8", new ByteArrayInputStream(new byte[0]));
    }

    private int dp(int value) {
        return Math.round(
            TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP,
                value,
                getResources().getDisplayMetrics()
            )
        );
    }

    private void applyCinemaWindowChrome(boolean immersiveLandscape) {
        Window window = getWindow();
        if (window == null) return;

        window.getDecorView().setBackgroundColor(Color.BLACK);
        window.setStatusBarColor(Color.BLACK);
        window.setNavigationBarColor(Color.BLACK);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams lp = window.getAttributes();
            lp.layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            window.setAttributes(lp);
        }

        WindowInsetsControllerCompat controller =
            WindowCompat.getInsetsController(window, window.getDecorView());

        if (immersiveLandscape) {
            WindowCompat.setDecorFitsSystemWindows(window, false);
            if (controller != null) {
                controller.setSystemBarsBehavior(
                    WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                );
                controller.hide(WindowInsetsCompat.Type.systemBars());
            }
            window.getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    | View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
            );
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
        } else {
            WindowCompat.setDecorFitsSystemWindows(window, true);
            if (controller != null) {
                controller.setAppearanceLightStatusBars(false);
                controller.setAppearanceLightNavigationBars(false);
                controller.show(WindowInsetsCompat.Type.systemBars());
            }
            window.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        }
    }

    private void hideNativeCustomFullscreen() {
        if (customFullscreenView != null) {
            ViewGroup decor = (ViewGroup) getWindow().getDecorView();
            decor.removeView(customFullscreenView);
            customFullscreenView = null;
        }
        if (customViewCallback != null) {
            try {
                customViewCallback.onCustomViewHidden();
            } catch (Exception ignored) {}
            customViewCallback = null;
        }
        applyCinemaWindowChrome(false);
    }

    private String buildYoutubeTheaterScript() {
        String coverRule = ytFillCover ? "cover" : "contain";
        return "(function(){"
            + "try{"
            + "var st=document.getElementById('openframe-yt-clean');"
            + "if(!st){st=document.createElement('style');st.id='openframe-yt-clean';document.head.appendChild(st);}"
            + "st.textContent='html,body{background:#000!important;margin:0!important;padding:0!important;overflow:hidden!important;}"
            + "ytm-mobile-topbar-renderer,.mobile-topbar-header,ytm-single-column-watch-next-results-renderer,ytm-item-section-renderer,ytm-companion-slot-renderer,.ytm-autonav-bar,ytm-mealbar-promo-renderer,yt-upsell-dialog-renderer,.ytp-watermark,.ytp-youtube-button,.ytp-chrome-top,.ytp-paid-content-overlay,ytm-promoted-sparkles-web-renderer,a[href*=\"accounts.google.com/ServiceLogin\"][aria-label*=\"Sign\"],[class*=\"upsell\"]{display:none!important;opacity:0!important;pointer-events:none!important;}"
            + "#player-container-id,.player-container,#player,#movie_player,.html5-video-player{position:fixed!important;inset:0!important;top:0!important;left:0!important;width:100vw!important;height:100vh!important;max-height:100vh!important;z-index:99999!important;background:#000!important;margin:0!important;padding:0!important;}"
            + "video.html5-main-video,video{position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;object-fit:" + coverRule + "!important;background:#000!important;}';"
            + "var skip=document.querySelector('.ytp-ad-skip-button,.ytp-skip-ad-button,.ytp-ad-skip-button-modern');"
            + "if(skip){skip.click();}"
            + "var p=document.querySelector('#movie_player,.html5-video-player');"
            + "var v=document.querySelector('video');"
            + "var errEl=document.querySelector('.ytp-error,.ytp-error-content-wrap-reason,ytm-player-error-message-renderer,yt-player-error-message-renderer,.player-error-message');"
            + "var bodyTxt=(document.body&&document.body.innerText?document.body.innerText:'').toLowerCase();"
            + "var errTxt=(errEl&&errEl.innerText?errEl.innerText:'').toLowerCase();"
            + "var isUnavailable=!(v&&v.videoWidth>0)&&((errTxt.length>4)||(bodyTxt.indexOf('not made this video available in your country')!==-1)||(bodyTxt.indexOf('video unavailable')!==-1)||(bodyTxt.indexOf('this video is private')!==-1));"
            + "if(isUnavailable&&!window.__ofReportedError){"
            + "  window.__ofReportedError=true;"
            + "  if(window.OpenFrameYtEvents&&window.OpenFrameYtEvents.onPlaybackError){"
            + "    window.OpenFrameYtEvents.onPlaybackError(errTxt||bodyTxt.slice(0,180));"
            + "  }"
            + "  return;"
            + "}"
            + "if(v){"
            + "  if(p&&(p.classList.contains('ad-showing')||p.classList.contains('ad-interrupting'))){"
            + "    v.muted=true;try{v.playbackRate=16;}catch(e){}"
            + "  }else{"
            + "    try{if(v.playbackRate>2)v.playbackRate=1;}catch(e){}"
            + "    if(v.paused&&!window.__ofUserPaused){v.muted=false;v.volume=1;var pr=v.play();if(pr&&pr.catch){pr.catch(function(){});}}"
            + "  }"
            + "}"
            + "var unmute=document.querySelector('.ytp-unmute');if(unmute&&unmute.offsetParent!==null){unmute.click();}"
            + "}catch(err){}"
            + "})();";
    }

    public class YoutubeEventsBridge {
        @JavascriptInterface
        public void onPlaybackError(final String reason) {
            runOnUiThread(() -> {
                if (!ytActive || ytLoginMode || ytBrowserMode) return;
                final String failedId = currentYoutubeVideoId;
                final String safeReason = reason != null ? reason.replace("'", " ").replace("\n", " ") : "unavailable";
                closeYoutubeOverlayInternal();
                Bridge capBridge = getBridge();
                WebView mainWv = capBridge != null ? capBridge.getWebView() : null;
                if (mainWv != null) {
                    mainWv.evaluateJavascript(
                        "(function(){ try { if (window.__openframeNativeYtError) { window.__openframeNativeYtError(" +
                            JSONObject.quote(failedId) +
                            ", " +
                            JSONObject.quote(safeReason) +
                        "); } } catch(e){} })()",
                        null
                    );
                }
            });
        }
    }

    @SuppressLint({"SetJavaScriptEnabled", "JavascriptInterface"})
    private void ensureYoutubeOverlayCreated() {
        if (ytOverlayContainer != null && ytWebView != null) return;
        FrameLayout contentRoot = findViewById(android.R.id.content);
        if (contentRoot == null) return;

        ytOverlayContainer = new FrameLayout(this);
        ytOverlayContainer.setBackgroundColor(Color.BLACK);
        ytOverlayContainer.setVisibility(View.GONE);

        ytWebView = new WebView(this);
        ytWebView.setBackgroundColor(Color.BLACK);
        WebSettings ws = ytWebView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setMediaPlaybackRequiresUserGesture(false);
        ws.setUseWideViewPort(true);
        ws.setLoadWithOverviewMode(true);
        ws.setSupportMultipleWindows(false);
        ws.setJavaScriptCanOpenWindowsAutomatically(false);
        ws.setUserAgentString(MOBILE_CHROME_UA);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            ws.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        }

        ytWebView.addJavascriptInterface(new YoutubeEventsBridge(), "OpenFrameYtEvents");

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(ytWebView, true);

        ytWebView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (customFullscreenView != null) {
                    callback.onCustomViewHidden();
                    return;
                }
                customFullscreenView = view;
                customViewCallback = callback;
                view.setBackgroundColor(Color.BLACK);
                FrameLayout decor = (FrameLayout) getWindow().getDecorView();
                decor.addView(
                    view,
                    new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                );
                applyCinemaWindowChrome(true);
            }

            @Override
            public void onHideCustomView() {
                hideNativeCustomFullscreen();
            }
        });

        ytWebView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request != null ? request.getUrl() : null;
                if (isBlockedAdUrl(url)) {
                    return emptyBlockedResponse(url);
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request != null ? request.getUrl() : null;
                if (url == null) return false;
                String scheme = url.getScheme() != null ? url.getScheme().toLowerCase(Locale.ROOT) : "";
                if ("intent".equals(scheme) || "market".equals(scheme) || isBlockedAdUrl(url)) {
                    return true;
                }
                if (!"https".equals(scheme) && !"http".equals(scheme)) {
                    return true;
                }
                String host = url.getHost() != null ? url.getHost().toLowerCase(Locale.ROOT) : "";
                String path = url.getPath() != null ? url.getPath().toLowerCase(Locale.ROOT) : "";
                if (ytLoginMode || ytBrowserMode) {
                    return !(host.endsWith("google.com") || host.endsWith("youtube.com") || host.endsWith("youtu.be") || host.endsWith("gstatic.com") || host.endsWith("googlevideo.com") || host.endsWith("ytimg.com"));
                }
                if (host.equals("consent.youtube.com") || host.equals("consent.google.com")) {
                    return false;
                }
                if (host.endsWith("youtube.com")) {
                    if (path.startsWith("/watch") || path.startsWith("/shorts/") || path.startsWith("/live/") || path.startsWith("/s/") || path.startsWith("/youtubei/")) {
                        return false;
                    }
                    return true;
                }
                if (host.endsWith("googlevideo.com") || host.endsWith("ytimg.com") || host.endsWith("gstatic.com")) {
                    return false;
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                CookieManager.getInstance().flush();
                if (!ytLoginMode && !ytBrowserMode && ytActive && view != null) {
                    String js = buildYoutubeTheaterScript();
                    view.evaluateJavascript(js, null);
                    for (int delayMs : new int[] { 600, 1500, 3000, 5000 }) {
                        mainHandler.postDelayed(() -> {
                            if (ytActive && !ytLoginMode && !ytBrowserMode && ytWebView != null) {
                                ytWebView.evaluateJavascript(buildYoutubeTheaterScript(), null);
                            }
                        }, delayMs);
                    }
                }
            }
        });

        ytOverlayContainer.addView(
            ytWebView,
            new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        );

        // Compact Back / Exit pill visible in Full Display, Login, or Full YouTube Backup mode
        ytFloatingBackBtn = new TextView(this);
        ytFloatingBackBtn.setText("← Back");
        ytFloatingBackBtn.setTextColor(Color.WHITE);
        ytFloatingBackBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        ytFloatingBackBtn.setPadding(dp(12), dp(7), dp(12), dp(7));
        GradientDrawable pillBg = new GradientDrawable();
        pillBg.setColor(Color.argb(220, 16, 16, 20));
        pillBg.setCornerRadius(dp(9));
        pillBg.setStroke(dp(1), Color.argb(95, 255, 255, 255));
        ytFloatingBackBtn.setBackground(pillBg);
        ytFloatingBackBtn.setVisibility(View.GONE);
        ytFloatingBackBtn.setOnClickListener(v -> {
            if (ytLoginMode || ytBrowserMode) {
                closeYoutubeOverlayInternal();
            } else {
                Bridge capBridge = getBridge();
                WebView mainWv = capBridge != null ? capBridge.getWebView() : null;
                if (mainWv != null) {
                    mainWv.evaluateJavascript(
                        "(function(){ try { if (window.__openframeExitFullDisplay) { window.__openframeExitFullDisplay(); } else if (window.__openframeHandleBack) { window.__openframeHandleBack(); } } catch(e){} })()",
                        null
                    );
                }
            }
        });

        FrameLayout.LayoutParams btnLp = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        btnLp.gravity = Gravity.TOP | Gravity.START;
        btnLp.leftMargin = dp(12);
        btnLp.topMargin = dp(12);
        ytOverlayContainer.addView(ytFloatingBackBtn, btnLp);

        contentRoot.addView(
            ytOverlayContainer,
            new FrameLayout.LayoutParams(1, 1)
        );
    }

    private void positionYoutubeOverlay(
        float cssLeft,
        float cssTop,
        float cssWidth,
        float cssHeight,
        float viewportWidth,
        float viewportHeight,
        boolean visible,
        boolean showBackPill
    ) {
        ensureYoutubeOverlayCreated();
        if (ytOverlayContainer == null || ytWebView == null) return;
        if (!visible || cssWidth < 20f || cssHeight < 20f) {
            ytOverlayContainer.setVisibility(View.GONE);
            return;
        }

        Bridge capBridge = getBridge();
        WebView mainWv = capBridge != null ? capBridge.getWebView() : null;
        View contentRoot = findViewById(android.R.id.content);
        if (mainWv == null || contentRoot == null) return;

        int[] wvLoc = new int[2];
        int[] rootLoc = new int[2];
        mainWv.getLocationInWindow(wvLoc);
        contentRoot.getLocationInWindow(rootLoc);

        int offsetX = wvLoc[0] - rootLoc[0];
        int offsetY = wvLoc[1] - rootLoc[1];
        float scaleX = viewportWidth > 0 ? ((float) mainWv.getWidth() / viewportWidth) : 1f;
        float scaleY = viewportHeight > 0 ? ((float) mainWv.getHeight() / viewportHeight) : 1f;

        int left = offsetX + Math.round(cssLeft * scaleX);
        int top = offsetY + Math.round(cssTop * scaleY);
        int width = Math.max(1, Math.round(cssWidth * scaleX));
        int height = Math.max(1, Math.round(cssHeight * scaleY));

        FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) ytOverlayContainer.getLayoutParams();
        lp.leftMargin = left;
        lp.topMargin = top;
        lp.width = width;
        lp.height = height;
        ytOverlayContainer.setLayoutParams(lp);
        ytOverlayContainer.setVisibility(View.VISIBLE);
        ytOverlayContainer.bringToFront();

        if (ytFloatingBackBtn != null) {
            ytFloatingBackBtn.setVisibility(showBackPill ? View.VISIBLE : View.GONE);
            ytFloatingBackBtn.setText(
                ytBrowserMode
                    ? "← Back to CinePulse"
                    : ytLoginMode
                    ? "← Done · Back to CinePulse"
                    : "← Exit Full"
            );
        }
    }

    private void cleanupAllOtaDirectories() {
        try {
            File[] children = getFilesDir().listFiles();
            if (children != null) {
                for (File child : children) {
                    String nm = child.getName();
                    if (nm.startsWith("ota_live_") || nm.startsWith("ota_stage_")) {
                        deleteRecursive(child);
                    }
                }
            }
        } catch (Exception ignored) {}
    }

    private void verifyOrRecoverOtaBundleBeforeLoad() {
        try {
            SharedPreferences capPrefs = getSharedPreferences(
                com.getcapacitor.plugin.WebView.WEBVIEW_PREFS_NAME,
                Context.MODE_PRIVATE
            );
            SharedPreferences otaPrefs = getSharedPreferences(OTA_PREFS_NAME, Context.MODE_PRIVATE);

            long apkUpdateTime = 0L;
            try {
                PackageInfo pkg = getPackageManager().getPackageInfo(getPackageName(), 0);
                if (pkg != null) apkUpdateTime = pkg.lastUpdateTime;
            } catch (Exception ignored) {}

            long savedApkUpdateTime = otaPrefs.getLong(OTA_KEY_APK_UPDATE_TIME, 0L);
            int storedOtaBuild = otaPrefs.getInt(OTA_KEY_BUILD, 0);
            boolean apkWasReinstalledOrUpgraded =
                (apkUpdateTime > 0L && savedApkUpdateTime != apkUpdateTime) ||
                (storedOtaBuild > 0 && storedOtaBuild <= BUNDLED_APP_BUILD_NUMBER);

            if (apkWasReinstalledOrUpgraded) {
                capPrefs.edit().remove(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH).commit();
                otaPrefs
                    .edit()
                    .remove(OTA_KEY_BUILD)
                    .remove(OTA_KEY_VERSION)
                    .putLong(OTA_KEY_APK_UPDATE_TIME, apkUpdateTime)
                    .commit();
                cleanupAllOtaDirectories();
                pendingWebViewCacheClear = true;
                return;
            }

            String capPath = capPrefs.getString(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH, null);
            if (capPath != null && !capPath.isEmpty()) {
                File dir = new File(capPath);
                File idx = new File(dir, "index.html");
                if (!dir.exists() || !idx.exists() || idx.length() < 150L) {
                    capPrefs.edit().remove(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH).commit();
                    otaPrefs
                        .edit()
                        .remove(OTA_KEY_BUILD)
                        .remove(OTA_KEY_VERSION)
                        .commit();
                    pendingWebViewCacheClear = true;
                }
            }
        } catch (Exception ignored) {}
    }

    private int getInstalledOtaBuild() {
        try {
            SharedPreferences capPrefs = getSharedPreferences(
                com.getcapacitor.plugin.WebView.WEBVIEW_PREFS_NAME,
                Context.MODE_PRIVATE
            );
            String capPath = capPrefs.getString(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH, null);
            if (capPath != null && !capPath.isEmpty()) {
                File idx = new File(capPath, "index.html");
                if (!idx.exists() || idx.length() < 150L) {
                    return BUNDLED_APP_BUILD_NUMBER;
                }
                int stored = getSharedPreferences(OTA_PREFS_NAME, Context.MODE_PRIVATE).getInt(OTA_KEY_BUILD, 0);
                return Math.max(BUNDLED_APP_BUILD_NUMBER, stored);
            }
            return BUNDLED_APP_BUILD_NUMBER;
        } catch (Exception ignored) {
            return BUNDLED_APP_BUILD_NUMBER;
        }
    }

    private void emitOtaProgressToWebView(final int percent, final String status) {
        mainHandler.post(() -> {
            Bridge capBridge = getBridge();
            WebView mainWv = capBridge != null ? capBridge.getWebView() : null;
            if (mainWv != null) {
                mainWv.evaluateJavascript(
                    "(function(){ try { if (window.__openframeOtaProgress) { window.__openframeOtaProgress("
                        + percent + ", " + JSONObject.quote(status != null ? status : "")
                        + "); } } catch(e){} })()",
                    null
                );
            }
        });
    }

    private void emitOtaResultToWebView(final boolean ok, final String message) {
        mainHandler.post(() -> {
            Bridge capBridge = getBridge();
            WebView mainWv = capBridge != null ? capBridge.getWebView() : null;
            if (mainWv != null) {
                mainWv.evaluateJavascript(
                    "(function(){ try { if (window.__openframeOtaResult) { window.__openframeOtaResult("
                        + (ok ? "true" : "false") + ", " + JSONObject.quote(message != null ? message : "")
                        + "); } } catch(e){} })()",
                    null
                );
            }
        });
    }

    private static void deleteRecursive(File target) {
        if (target == null || !target.exists()) return;
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File child : children) {
                    deleteRecursive(child);
                }
            }
        }
        //noinspection ResultOfMethodCallIgnored
        target.delete();
    }

    private byte[] downloadBytesFollowingRedirects(String urlStr) throws IOException {
        HttpURLConnection conn = null;
        String current = urlStr;
        for (int hop = 0; hop <= 4; hop++) {
            conn = (HttpURLConnection) new URL(current).openConnection();
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(30000);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestProperty("Cache-Control", "no-cache");
            conn.setRequestProperty("User-Agent", MOBILE_CHROME_UA);
            int code = conn.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc != null && !loc.isEmpty()) {
                    current = new URL(new URL(current), loc).toString();
                    continue;
                }
            }
            if (code < 200 || code >= 300) {
                conn.disconnect();
                throw new IOException("HTTP " + code + " fetching " + current);
            }
            try (InputStream in = new BufferedInputStream(conn.getInputStream())) {
                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) != -1) {
                    baos.write(buf, 0, n);
                }
                return baos.toByteArray();
            } finally {
                conn.disconnect();
            }
        }
        throw new IOException("Too many redirects fetching " + urlStr);
    }

    private void startOtaDownload(final String manifestUrl, final int targetBuild, final String targetVersion) {
        if (otaDownloading) return;
        if (manifestUrl == null || (!manifestUrl.startsWith("https://") && !manifestUrl.startsWith("http://127.0.0.1") && !manifestUrl.startsWith("http://localhost"))) {
            emitOtaResultToWebView(false, "Invalid OTA update server address.");
            return;
        }
        if (manifestUrl.contains("by7484040420-cell/Ai/") || targetBuild <= getInstalledOtaBuild()) {
            emitOtaResultToWebView(true, "Already running latest build.");
            return;
        }
        otaDownloading = true;
        if (otaExecutor == null || otaExecutor.isShutdown()) {
            otaExecutor = Executors.newSingleThreadExecutor();
        }
        otaExecutor.execute(() -> {
            File stageDir = new File(getFilesDir(), "ota_stage_" + targetBuild + "_" + System.currentTimeMillis());
            try {
                emitOtaProgressToWebView(6, "Connecting to CinePulse update server...");
                byte[] manifestBytes = downloadBytesFollowingRedirects(manifestUrl);
                JSONObject manifestJson = new JSONObject(new String(manifestBytes, StandardCharsets.UTF_8));
                int manifestBuild = manifestJson.optInt("buildNumber", 0);
                if (manifestBuild <= 0 || manifestBuild <= getInstalledOtaBuild()) {
                    emitOtaProgressToWebView(100, "Already on latest build.");
                    emitOtaResultToWebView(true, "Already running latest build.");
                    return;
                }
                JSONArray files = manifestJson.optJSONArray("files");
                if (files == null || files.length() == 0) {
                    throw new IOException("Update package has no app files.");
                }
                if (!stageDir.exists() && !stageDir.mkdirs()) {
                    throw new IOException("Could not create update folder on device.");
                }

                URL baseCtx = new URL(manifestUrl);
                String canonicalStage = stageDir.getCanonicalPath() + File.separator;
                int total = files.length();
                for (int i = 0; i < total; i++) {
                    JSONObject item = files.optJSONObject(i);
                    if (item == null) continue;
                    String relPath = item.optString("path", "").replace('\\', '/').replaceAll("^/+", "");
                    String fileUrl = item.optString("url", "");
                    if (relPath.isEmpty() || fileUrl.isEmpty() || relPath.contains("..")) continue;
                    // Never waste mobile bandwidth downloading unused dev screenshots/recordings or duplicate assets
                    if (relPath.startsWith("assets/aistudio/") || relPath.startsWith("src/assets/")) continue;

                    String resolvedFileUrl = new URL(baseCtx, fileUrl).toString();
                    File outFile = new File(stageDir, relPath);
                    if (!outFile.getCanonicalPath().startsWith(canonicalStage)) {
                        throw new IOException("Unsafe file path in update bundle.");
                    }
                    File parent = outFile.getParentFile();
                    if (parent != null && !parent.exists() && !parent.mkdirs()) {
                        throw new IOException("Could not create directory " + relPath);
                    }
                    long expectedSize = item.optLong("size", 0L);
                    byte[] data = null;
                    IOException lastErr = null;
                    int maxAttempts = 4;
                    for (int attempt = 0; attempt < maxAttempts; attempt++) {
                        try {
                            if (attempt > 0) {
                                emitOtaProgressToWebView(
                                    Math.min(95, 10 + Math.round((i * 85f) / Math.max(1, total))),
                                    "Retrying file (" + (i + 1) + "/" + total + ")..."
                                );
                                try {
                                    Thread.sleep(Math.min(3000L, 600L * attempt));
                                } catch (InterruptedException ie) {
                                    Thread.currentThread().interrupt();
                                    throw new IOException("Update interrupted.");
                                }
                            }
                            byte[] candidate = downloadBytesFollowingRedirects(resolvedFileUrl);
                            if (expectedSize > 0L && candidate.length != expectedSize) {
                                throw new IOException("Incomplete download for " + relPath);
                            }
                            data = candidate;
                            lastErr = null;
                            break;
                        } catch (IOException dlErr) {
                            lastErr = dlErr;
                        }
                    }
                    if (data == null) {
                        throw lastErr != null ? lastErr : new IOException("Failed downloading " + relPath);
                    }
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        fos.write(data);
                    }
                    int pct = 10 + Math.round(((i + 1) * 85f) / Math.max(1, total));
                    emitOtaProgressToWebView(Math.min(95, pct), "Downloading files (" + (i + 1) + "/" + total + ")...");
                }

                File indexFile = new File(stageDir, "index.html");
                if (!indexFile.exists() || indexFile.length() < 150L) {
                    throw new IOException("Update missing index.html.");
                }

                File liveDir = new File(getFilesDir(), "ota_live_" + manifestBuild + "_" + System.currentTimeMillis());
                if (!stageDir.renameTo(liveDir)) {
                    liveDir = stageDir;
                }

                getSharedPreferences(OTA_PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putInt(OTA_KEY_BUILD, manifestBuild)
                    .putString(OTA_KEY_VERSION, manifestJson.optString("version", targetVersion != null ? targetVersion : ""))
                    .apply();

                getSharedPreferences(com.getcapacitor.plugin.WebView.WEBVIEW_PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putString(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH, liveDir.getAbsolutePath())
                    .apply();

                File[] children = getFilesDir().listFiles();
                if (children != null) {
                    String keepName = liveDir.getName();
                    for (File child : children) {
                        String nm = child.getName();
                        if ((nm.startsWith("ota_live_") || nm.startsWith("ota_stage_")) && !nm.equals(keepName)) {
                            deleteRecursive(child);
                        }
                    }
                }

                emitOtaProgressToWebView(100, "Update ready! Launching new version...");
                final File finalLiveDir = liveDir;
                mainHandler.post(() -> {
                    Bridge capBridge = getBridge();
                    if (capBridge != null) {
                        WebView mainWv = capBridge.getWebView();
                        if (mainWv != null) {
                            mainWv.clearCache(true);
                        }
                        capBridge.setServerBasePath(finalLiveDir.getAbsolutePath());
                    }
                    emitOtaResultToWebView(true, "Updated to v" + (targetVersion != null ? targetVersion : ""));
                });
            } catch (Exception err) {
                deleteRecursive(stageDir);
                final String errMsg = err.getMessage() != null ? err.getMessage() : "Update failed";
                emitOtaResultToWebView(false, errMsg);
            } finally {
                otaDownloading = false;
            }
        });
    }

    private void closeYoutubeOverlayInternal() {
        ytActive = false;
        ytLoginMode = false;
        ytBrowserMode = false;
        currentYoutubeVideoId = "";
        if (ytWebView != null) {
            ytWebView.evaluateJavascript(
                "try{window.__ofReportedError=false;var v=document.querySelector('video');if(v){v.pause();v.src='';}}catch(e){}",
                null
            );
            ytWebView.loadUrl("about:blank");
            ytWebView.onPause();
        }
        if (ytOverlayContainer != null) {
            ytOverlayContainer.setVisibility(View.GONE);
        }
    }

    // ==================== Built-in 127.0.0.1 Direct HLS & Media Proxy Server ====================

    private void startLocalStreamServer() {
        if (localProxySocket != null && !localProxySocket.isClosed()) return;
        try {
            localProxySocket = new ServerSocket(0, 64, InetAddress.getByName("127.0.0.1"));
            localProxyPort = localProxySocket.getLocalPort();
        } catch (IOException e) {
            localProxySocket = null;
            localProxyPort = 0;
            return;
        }
        localProxyPool = Executors.newCachedThreadPool();
        Thread acceptThread = new Thread(() -> {
            try {
                while (localProxySocket != null && !localProxySocket.isClosed()) {
                    final Socket client = localProxySocket.accept();
                    if (localProxyPool != null && !localProxyPool.isShutdown()) {
                        localProxyPool.execute(() -> handleLocalProxyClient(client));
                    } else {
                        client.close();
                    }
                }
            } catch (IOException ignored) {
                // Server stopped cleanly on destroy
            }
        }, "openframe-local-stream");
        acceptThread.setDaemon(true);
        acceptThread.start();
    }

    private void stopLocalStreamServer() {
        try {
            if (localProxySocket != null) localProxySocket.close();
        } catch (IOException ignored) {}
        localProxySocket = null;
        if (localProxyPool != null) localProxyPool.shutdownNow();
        localProxyPool = null;
    }

    private void handleLocalProxyClient(Socket client) {
        try (Socket s = client) {
            s.setSoTimeout(15000);
            BufferedReader reader = new BufferedReader(
                new InputStreamReader(s.getInputStream(), StandardCharsets.UTF_8)
            );
            String requestLine = reader.readLine();
            if (requestLine == null || requestLine.isEmpty()) return;

            String[] parts = requestLine.split(" ");
            if (parts.length < 2) return;
            String method = parts[0].toUpperCase(Locale.ROOT);
            String rawTarget = parts[1];

            String rangeHeader = null;
            String line;
            while ((line = reader.readLine()) != null && !line.isEmpty()) {
                int idx = line.indexOf(':');
                if (idx > 0 && "range".equalsIgnoreCase(line.substring(0, idx).trim())) {
                    rangeHeader = line.substring(idx + 1).trim();
                }
            }

            OutputStream out = s.getOutputStream();
            if ("OPTIONS".equals(method)) {
                writeHttpHeaders(out, 204, "No Content", "text/plain", -1, null, null);
                out.flush();
                return;
            }

            if (rawTarget.startsWith("/dm-hls/")) {
                String pathPart = rawTarget.split("\\?")[0];
                String dmId = pathPart.substring("/dm-hls/".length()).replaceAll("(?i)\\.m3u8$", "");
                if (!dmId.matches("^[a-zA-Z0-9]{4,24}$")) {
                    writeSimpleResponse(out, 400, "Invalid DM ID");
                    return;
                }
                String[] resolved = resolveDmManifestOnPhone(dmId);
                if (resolved == null) {
                    writeSimpleResponse(out, 404, "Stream manifest unavailable");
                    return;
                }
                String rewritten = rewriteM3u8ForLocalProxy(resolved[0], resolved[1], "https://www.dailymotion.com/");
                byte[] body = rewritten.getBytes(StandardCharsets.UTF_8);
                writeHttpHeaders(
                    out,
                    200,
                    "OK",
                    "application/vnd.apple.mpegurl; charset=utf-8",
                    body.length,
                    null,
                    null
                );
                out.write(body);
                out.flush();
                return;
            }

            if (rawTarget.startsWith("/vega-poster")) {
                String pathParam = extractQueryParam(rawTarget, "path");
                if (pathParam == null || pathParam.isEmpty() || !pathParam.startsWith("/")) {
                    writeSimpleResponse(out, 400, "Invalid poster path");
                    return;
                }
                String[] vegaHosts = new String[] {
                    "https://vegamovies31.co.in",
                    "https://vegamovies30.co.in",
                    "https://vegamovies29.co.in",
                    "https://vegamovies28.co.in",
                    "https://vegamovies.pm"
                };
                for (String host : vegaHosts) {
                    String currentUrl = host + pathParam;
                    for (int hop = 0; hop <= 3; hop++) {
                        HttpURLConnection conn = null;
                        try {
                            conn = (HttpURLConnection) new URL(currentUrl).openConnection();
                            conn.setConnectTimeout(6000);
                            conn.setReadTimeout(8000);
                            conn.setInstanceFollowRedirects(false);
                            conn.setRequestProperty("User-Agent", MOBILE_CHROME_UA);
                            conn.setRequestProperty("Referer", host + "/");
                            int code = conn.getResponseCode();
                            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                                String loc = conn.getHeaderField("Location");
                                conn.disconnect();
                                if (loc != null && !loc.isEmpty()) {
                                    currentUrl = new URL(new URL(currentUrl), loc).toString();
                                    continue;
                                }
                                break;
                            }
                            if (code >= 200 && code < 300) {
                                byte[] imgBytes;
                                try (InputStream in = new BufferedInputStream(conn.getInputStream())) {
                                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                                    byte[] buf = new byte[16384];
                                    int n;
                                    while ((n = in.read(buf)) != -1) baos.write(buf, 0, n);
                                    imgBytes = baos.toByteArray();
                                }
                                String ct = conn.getContentType() != null ? conn.getContentType() : "image/webp";
                                conn.disconnect();
                                writeHttpHeaders(out, 200, "OK", ct, imgBytes.length, null, null);
                                out.write(imgBytes);
                                out.flush();
                                return;
                            }
                            conn.disconnect();
                            break;
                        } catch (Exception ignored) {
                            if (conn != null) conn.disconnect();
                            break;
                        }
                    }
                }
                writeSimpleResponse(out, 404, "Poster not found");
                return;
            }

            if (rawTarget.startsWith("/hdplay-api")) {
                int qIdx = rawTarget.indexOf('?');
                String qs = qIdx >= 0 ? rawTarget.substring(qIdx) : "";
                String[] hpHosts = new String[] {
                    "https://hdplay4u.net",
                    "https://hdplay4u.cc",
                    "https://hdplay4u.org"
                };
                for (String host : hpHosts) {
                    try {
                        HttpURLConnection conn = (HttpURLConnection) new URL(host + "/api/search.php" + qs).openConnection();
                        conn.setConnectTimeout(7000);
                        conn.setReadTimeout(9000);
                        conn.setRequestProperty("User-Agent", MOBILE_CHROME_UA);
                        conn.setRequestProperty("Accept", "application/json");
                        conn.setRequestProperty("Referer", host + "/");
                        int code = conn.getResponseCode();
                        if (code >= 200 && code < 300) {
                            String json = readStreamToString(conn.getInputStream());
                            conn.disconnect();
                            byte[] body = json.getBytes(StandardCharsets.UTF_8);
                            writeHttpHeaders(out, 200, "OK", "application/json; charset=utf-8", body.length, null, null);
                            out.write(body);
                            out.flush();
                            return;
                        }
                        conn.disconnect();
                    } catch (Exception ignored) {}
                }
                writeSimpleResponse(out, 502, "HDPlay API unavailable");
                return;
            }

            if (rawTarget.startsWith("/mirror-probe")) {
                String probeUrl = extractQueryParam(rawTarget, "url");
                if (probeUrl == null ||
                    (!probeUrl.startsWith("https://") && !probeUrl.startsWith("http://"))) {
                    byte[] body = "{\"ok\":false,\"dead\":true,\"status\":0,\"statusLabel\":\"unsupported\",\"reason\":\"invalid_url\"}".getBytes(StandardCharsets.UTF_8);
                    writeHttpHeaders(out, 400, "Bad Request", "application/json; charset=utf-8", body.length, null, null);
                    out.write(body);
                    out.flush();
                    return;
                }
                long t0 = System.currentTimeMillis();
                HttpURLConnection conn = null;
                boolean dead = false;
                boolean embeddable = true;
                int status = 0;
                String statusLabel = "available";
                String reason = "";
                try {
                    conn = (HttpURLConnection) new URL(probeUrl).openConnection();
                    conn.setInstanceFollowRedirects(true);
                    conn.setConnectTimeout(4500);
                    conn.setReadTimeout(5000);
                    conn.setRequestProperty("User-Agent", MOBILE_CHROME_UA);
                    conn.setRequestProperty("Accept", "text/html,application/xhtml+xml,application/vnd.apple.mpegurl,*/*");
                    try {
                        URL parsedProbe = new URL(probeUrl);
                        conn.setRequestProperty("Referer", parsedProbe.getProtocol() + "://" + parsedProbe.getAuthority() + "/");
                    } catch (Exception ignored) {}
                    status = conn.getResponseCode();
                    String xfo = conn.getHeaderField("X-Frame-Options");
                    String csp = conn.getHeaderField("Content-Security-Policy");
                    String ct = conn.getHeaderField("Content-Type");
                    String xfoL = xfo != null ? xfo.toLowerCase(Locale.ROOT) : "";
                    String cspL = csp != null ? csp.toLowerCase(Locale.ROOT) : "";
                    String ctL = ct != null ? ct.toLowerCase(Locale.ROOT) : "";
                    if (status == 401 || status == 403) {
                        // Match server.ts: bare HTTP probes lack WebView cookies/TLS fingerprint,
                        // so 401/403 from Cloudflare/hotlink guards must NOT skip working iframe embeds.
                        statusLabel = "auth_required";
                        dead = false;
                        reason = "HTTP " + status;
                    } else if (status == 503) {
                        statusLabel = "slow";
                        dead = false;
                        reason = "HTTP 503 (checking in player)";
                    } else if (status == 404 || status == 410 || status >= 500) {
                        statusLabel = "unavailable";
                        dead = true;
                        reason = "HTTP " + status;
                    } else if (xfoL.contains("deny") || xfoL.contains("sameorigin")) {
                        statusLabel = "unsupported";
                        embeddable = false;
                        dead = true;
                        reason = "X-Frame-Options blocked";
                    } else if (cspL.contains("frame-ancestors 'none'") || cspL.contains("frame-ancestors 'self'")) {
                        statusLabel = "unsupported";
                        embeddable = false;
                        dead = true;
                        reason = "CSP blocked";
                    } else if (ctL.contains("text/html") && status >= 200 && status < 300) {
                        InputStream is = conn.getInputStream();
                        byte[] buf = new byte[14000];
                        int total = 0;
                        int n;
                        while (total < buf.length && (n = is.read(buf, total, buf.length - total)) != -1) {
                            total += n;
                        }
                        String rawHtml = new String(buf, 0, Math.max(0, total), StandardCharsets.UTF_8);
                        String snippetRaw = rawHtml.toLowerCase(Locale.ROOT);
                        String trimmedRaw = snippetRaw.trim();
                        // Strip <script>, <style>, and comments so JS literals like 'Media not found'
                        // in working vidsrc.sh / hnembed.cc players never trigger false positives.
                        String visible = rawHtml
                            .replaceAll("(?is)<script[^>]*>.*?</script>", " ")
                            .replaceAll("(?is)<style[^>]*>.*?</style>", " ")
                            .replaceAll("(?s)<!--.*?-->", " ")
                            .replaceAll("<[^>]+>", " ")
                            .replaceAll("\\s+", " ")
                            .trim()
                            .toLowerCase(Locale.ROOT);
                        String finalUrl = conn.getURL() != null ? conn.getURL().toString().toLowerCase(Locale.ROOT) : "";
                        if (snippetRaw.contains("just a moment...")
                            || snippetRaw.contains("attention required! | cloudflare")) {
                            // Cloudflare JS challenges often succeed inside the real WebView iframe.
                            statusLabel = "slow";
                            dead = false;
                            reason = "cloudflare_challenge";
                        } else if (finalUrl.contains("://ww") && finalUrl.contains("?tkn=")
                            || "not found".equals(trimmedRaw)
                            || (trimmedRaw.length() < 220 && trimmedRaw.startsWith("not found"))
                            || visible.contains("media not found")
                            || visible.contains("this title isn't available")
                            || visible.contains("this title isn’t available")
                            || visible.contains("movie not found")
                            || visible.contains("video not found")
                            || visible.contains("file not found")
                            || visible.contains("not available yet")
                            || snippetRaw.contains("<title>404")
                            || visible.contains("404 not found")
                            || visible.contains("page not found")) {
                            statusLabel = "unavailable";
                            dead = true;
                            reason = "media_not_found";
                        }
                    }
                } catch (Exception ex) {
                    statusLabel = "unavailable";
                    dead = false;
                    reason = "probe_timeout";
                } finally {
                    if (conn != null) conn.disconnect();
                }
                long latencyMs = Math.max(0L, System.currentTimeMillis() - t0);
                if (!dead && "available".equals(statusLabel) && latencyMs > 2500L) {
                    statusLabel = "slow";
                }
                String json = "{\"ok\":" + (!dead)
                    + ",\"dead\":" + dead
                    + ",\"status\":" + status
                    + ",\"statusLabel\":\"" + statusLabel + "\""
                    + ",\"latencyMs\":" + latencyMs
                    + ",\"embeddable\":" + embeddable
                    + (reason.isEmpty() ? "" : ",\"reason\":\"" + reason.replace("\"", "") + "\"")
                    + "}";
                byte[] body = json.getBytes(StandardCharsets.UTF_8);
                writeHttpHeaders(out, 200, "OK", "application/json; charset=utf-8", body.length, null, null);
                out.write(body);
                out.flush();
                return;
            }

            if (rawTarget.startsWith("/proxy")) {
                String targetUrl = extractQueryParam(rawTarget, "url");
                if (targetUrl == null ||
                    (!targetUrl.startsWith("https://") && !targetUrl.startsWith("http://"))) {
                    writeSimpleResponse(out, 400, "Invalid proxy url");
                    return;
                }
                String refParam = extractQueryParam(rawTarget, "ref");
                boolean isSeg = "1".equals(extractQueryParam(rawTarget, "seg"));
                boolean headOnly = "HEAD".equals(method);
                proxyUpstreamUrl(targetUrl, refParam, isSeg, headOnly, rangeHeader, out);
                return;
            }

            writeSimpleResponse(out, 404, "Not found");
        } catch (Exception ignored) {
            // Connection closed by player/browser cleanly
        }
    }

    private String[] resolveDmManifestOnPhone(String dmId) {
        for (int attempt = 0; attempt < 2; attempt++) {
            boolean forceFresh = attempt == 1;
            DmCacheEntry entry = fetchDmHlsDataOnPhone(dmId, forceFresh);
            if (entry == null) continue;
            try {
                HttpURLConnection conn = (HttpURLConnection) new URL(entry.masterUrl).openConnection();
                conn.setConnectTimeout(7000);
                conn.setReadTimeout(9000);
                conn.setInstanceFollowRedirects(true);
                conn.setRequestProperty("User-Agent", DM_DESKTOP_UA);
                conn.setRequestProperty("Referer", "https://www.dailymotion.com/");
                conn.setRequestProperty("Origin", "https://www.dailymotion.com");
                if (entry.cookieHeader != null && !entry.cookieHeader.isEmpty()) {
                    conn.setRequestProperty("Cookie", entry.cookieHeader);
                }
                int code = conn.getResponseCode();
                if (code >= 200 && code < 300) {
                    String text = readStreamToString(conn.getInputStream());
                    if (text.contains("#EXTM3U")) {
                        return new String[] { text, conn.getURL().toString() };
                    }
                }
                conn.disconnect();
            } catch (Exception ignored) {}
        }
        return null;
    }

    private DmCacheEntry fetchDmHlsDataOnPhone(String dmId, boolean forceFresh) {
        synchronized (dmHlsCache) {
            if (!forceFresh) {
                DmCacheEntry cached = dmHlsCache.get(dmId);
                if (cached != null && cached.expiresAt > System.currentTimeMillis()) {
                    return cached;
                }
            } else {
                dmHlsCache.remove(dmId);
            }
        }
        try {
            HttpURLConnection conn = (HttpURLConnection) new URL(
                "https://www.dailymotion.com/player/metadata/video/" + dmId
            ).openConnection();
            conn.setConnectTimeout(7000);
            conn.setReadTimeout(8000);
            conn.setRequestProperty("User-Agent", DM_DESKTOP_UA);
            conn.setRequestProperty("Accept", "application/json, text/plain, */*");
            conn.setRequestProperty("Referer", "https://www.dailymotion.com/");
            conn.setRequestProperty("Origin", "https://www.dailymotion.com");

            if (conn.getResponseCode() != 200) return null;

            StringBuilder cookieSb = new StringBuilder();
            Map<String, List<String>> hdrs = conn.getHeaderFields();
            if (hdrs != null) {
                for (Map.Entry<String, List<String>> e : hdrs.entrySet()) {
                    if (e.getKey() != null && "set-cookie".equalsIgnoreCase(e.getKey()) && e.getValue() != null) {
                        for (String c : e.getValue()) {
                            String kv = c.split(";")[0].trim();
                            if (!kv.isEmpty()) {
                                if (cookieSb.length() > 0) cookieSb.append("; ");
                                cookieSb.append(kv);
                            }
                        }
                    }
                }
            }

            String jsonText = readStreamToString(conn.getInputStream());
            conn.disconnect();
            JSONObject obj = new JSONObject(jsonText);
            if (obj.has("error") && !obj.isNull("error")) return null;
            JSONObject qualities = obj.optJSONObject("qualities");
            if (qualities == null) return null;

            String masterUrl = "";
            JSONArray autoArr = qualities.optJSONArray("auto");
            if (autoArr != null && autoArr.length() > 0) {
                JSONObject first = autoArr.optJSONObject(0);
                if (first != null) masterUrl = first.optString("url", "");
            }
            if (masterUrl.isEmpty() || !masterUrl.startsWith("https://")) {
                Iterator<String> keys = qualities.keys();
                while (keys.hasNext()) {
                    JSONArray arr = qualities.optJSONArray(keys.next());
                    if (arr != null) {
                        for (int i = 0; i < arr.length(); i++) {
                            JSONObject item = arr.optJSONObject(i);
                            String candidate = item != null ? item.optString("url", "") : "";
                            if (candidate.startsWith("https://")) {
                                masterUrl = candidate;
                                break;
                            }
                        }
                    }
                    if (!masterUrl.isEmpty()) break;
                }
            }
            if (masterUrl.isEmpty()) return null;

            DmCacheEntry entry = new DmCacheEntry(
                masterUrl,
                cookieSb.toString(),
                System.currentTimeMillis() + 90_000L
            );
            synchronized (dmHlsCache) {
                dmHlsCache.put(dmId, entry);
            }
            return entry;
        } catch (Exception ignored) {
            return null;
        }
    }

    private void proxyUpstreamUrl(
        String targetUrl,
        String refParam,
        boolean isSeg,
        boolean headOnly,
        String rangeHeader,
        OutputStream out
    ) throws IOException {
        HttpURLConnection conn = null;
        String currentUrl = targetUrl;
        String effectiveRef = refParam;
        for (int hop = 0; hop <= 5; hop++) {
            conn = (HttpURLConnection) new URL(currentUrl).openConnection();
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(15000);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestProperty("User-Agent", DM_DESKTOP_UA);
            String lower = currentUrl.toLowerCase(Locale.ROOT);
            if (effectiveRef != null && (effectiveRef.startsWith("https://") || effectiveRef.startsWith("http://"))) {
                conn.setRequestProperty("Referer", effectiveRef);
                try {
                    URL refUrl = new URL(effectiveRef);
                    conn.setRequestProperty("Origin", refUrl.getProtocol() + "://" + refUrl.getAuthority());
                } catch (Exception ignored) {}
            } else if (lower.contains("dailymotion.com") || lower.contains("dmcdn.net")) {
                conn.setRequestProperty("Referer", "https://www.dailymotion.com/");
                conn.setRequestProperty("Origin", "https://www.dailymotion.com");
            } else if (lower.contains("vjobaio") || lower.contains("vidaraa") || lower.contains("pioqthn") || lower.contains("s1q2105")) {
                effectiveRef = "https://vjobaio.com/";
                conn.setRequestProperty("Referer", effectiveRef);
                conn.setRequestProperty("Origin", "https://vjobaio.com");
            } else if (lower.contains("filebin.net")) {
                conn.setRequestProperty("Cookie", "verified=2024-05-24");
            }
            if (rangeHeader != null && !rangeHeader.isEmpty()) {
                conn.setRequestProperty("Range", rangeHeader);
            }
            int hopCode = conn.getResponseCode();
            if (hopCode == 301 || hopCode == 302 || hopCode == 303 || hopCode == 307 || hopCode == 308) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc != null && !loc.isEmpty()) {
                    currentUrl = new URL(new URL(currentUrl), loc).toString();
                    continue;
                }
            }
            break;
        }
        if (conn == null) return;
        String lower = currentUrl.toLowerCase(Locale.ROOT);
        int code = conn.getResponseCode();
        InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
        String ct = conn.getContentType() != null ? conn.getContentType() : "application/octet-stream";
        String ctLower = ct.toLowerCase(Locale.ROOT);
        String finalUrl = conn.getURL().toString();
        boolean isM3u8 = ctLower.contains("mpegurl")
            || finalUrl.toLowerCase(Locale.ROOT).contains(".m3u8")
            || lower.contains(".m3u8");

        if (!isM3u8 && (ctLower.contains("text/html") || ctLower.contains("application/json") || ctLower.contains("javascript"))) {
            conn.disconnect();
            writeSimpleResponse(out, 502, "Upstream returned non-media response");
            return;
        }

        if (isM3u8 && in != null && code >= 200 && code < 300) {
            String text = readStreamToString(in);
            conn.disconnect();
            String rewritten = rewriteM3u8ForLocalProxy(text, finalUrl, effectiveRef);
            byte[] bytes = rewritten.getBytes(StandardCharsets.UTF_8);
            writeHttpHeaders(
                out,
                200,
                "OK",
                "application/vnd.apple.mpegurl; charset=utf-8",
                bytes.length,
                null,
                null
            );
            out.write(bytes);
            out.flush();
            return;
        }

        if (isSeg && (ctLower.contains("font/") || ctLower.contains("image/") || ctLower.contains("octet-stream"))) {
            ct = "video/mp2t";
        }

        byte[] peek = null;
        int peekLen = 0;
        BufferedInputStream bis = in != null ? new BufferedInputStream(in) : null;
        if (!isSeg && !isM3u8 && bis != null && (ctLower.isEmpty() || ctLower.contains("octet-stream") || ctLower.contains("text/plain"))) {
            peek = new byte[64];
            peekLen = bis.read(peek);
            if (peekLen > 0) {
                String headStr = new String(peek, 0, peekLen, StandardCharsets.UTF_8).trim();
                if (headStr.startsWith("#EXTM3U") && code >= 200 && code < 300) {
                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                    baos.write(peek, 0, peekLen);
                    byte[] restBuf = new byte[8192];
                    int r;
                    while ((r = bis.read(restBuf)) != -1) baos.write(restBuf, 0, r);
                    conn.disconnect();
                    String rewritten = rewriteM3u8ForLocalProxy(baos.toString(StandardCharsets.UTF_8.name()), finalUrl, effectiveRef);
                    byte[] bytes = rewritten.getBytes(StandardCharsets.UTF_8);
                    writeHttpHeaders(out, 200, "OK", "application/vnd.apple.mpegurl; charset=utf-8", bytes.length, null, null);
                    if (!headOnly) out.write(bytes);
                    out.flush();
                    return;
                }
                if (peekLen >= 4
                    && (peek[0] & 0xFF) == 0x1A
                    && (peek[1] & 0xFF) == 0x45
                    && (peek[2] & 0xFF) == 0xDF
                    && (peek[3] & 0xFF) == 0xA3) {
                    ct = "video/webm";
                } else if (ctLower.isEmpty() || ctLower.contains("octet-stream")) {
                    ct = "video/mp4";
                }
            }
        }

        long len = -1L;
        String lenHdr = conn.getHeaderField("Content-Length");
        if (lenHdr != null && !lenHdr.isEmpty()) {
            try {
                len = Long.parseLong(lenHdr.trim());
            } catch (NumberFormatException ignored) {}
        }
        String contentRange = conn.getHeaderField("Content-Range");
        String acceptRanges = conn.getHeaderField("Accept-Ranges");
        String reason = code == 206 ? "Partial Content" : (code >= 400 ? "Error" : "OK");
        writeHttpHeaders(
            out,
            code,
            reason,
            ct,
            len,
            contentRange,
            acceptRanges != null ? acceptRanges : "bytes"
        );
        if (!headOnly && bis != null) {
            if (peek != null && peekLen > 0) {
                out.write(peek, 0, peekLen);
            }
            byte[] buf = new byte[16384];
            int n;
            while ((n = bis.read(buf)) != -1) {
                out.write(buf, 0, n);
            }
        }
        out.flush();
        conn.disconnect();
    }

    private static String urlEncodeUtf8(String value) {
        try {
            return URLEncoder.encode(value, "UTF-8");
        } catch (Exception e) {
            return value;
        }
    }

    private String rewriteM3u8ForLocalProxy(String manifest, String baseUrl, String referer) {
        String base = "http://127.0.0.1:" + localProxyPort + "/proxy?url=";
        String refSuffix = (referer != null && !referer.isEmpty()) ? ("&ref=" + urlEncodeUtf8(referer)) : "";
        String[] lines = manifest.split("\\r?\\n");
        StringBuilder sb = new StringBuilder();
        Pattern uriPat = Pattern.compile("URI=\"([^\"]+)\"", Pattern.CASE_INSENSITIVE);
        URL ctxUrl = null;
        try {
            ctxUrl = new URL(baseUrl);
        } catch (Exception ignored) {}

        for (int i = 0; i < lines.length; i++) {
            String line = lines[i];
            String trimmed = line.trim();
            if (trimmed.isEmpty()) {
                sb.append(line).append('\n');
                continue;
            }
            if (trimmed.startsWith("#")) {
                Matcher m = uriPat.matcher(line);
                StringBuffer replaced = new StringBuffer();
                while (m.find()) {
                    String abs = resolveAbsoluteUrl(ctxUrl, m.group(1));
                    String prox = base + urlEncodeUtf8(abs) + refSuffix;
                    m.appendReplacement(replaced, Matcher.quoteReplacement("URI=\"" + prox + "\""));
                }
                m.appendTail(replaced);
                sb.append(replaced).append('\n');
            } else {
                String abs = resolveAbsoluteUrl(ctxUrl, trimmed);
                String segSuffix = abs.toLowerCase(Locale.ROOT).contains(".m3u8") ? "" : "&seg=1";
                sb.append(base).append(urlEncodeUtf8(abs)).append(refSuffix).append(segSuffix).append('\n');
            }
        }
        return sb.toString();
    }

    private static String resolveAbsoluteUrl(URL ctx, String rawRef) {
        try {
            if (ctx != null) {
                return new URL(ctx, rawRef.trim()).toString();
            }
            return rawRef.trim();
        } catch (Exception e) {
            return rawRef.trim();
        }
    }

    private static String extractQueryParam(String target, String key) {
        int qIdx = target.indexOf('?');
        if (qIdx < 0) return null;
        String query = target.substring(qIdx + 1);
        for (String pair : query.split("&")) {
            int eq = pair.indexOf('=');
            if (eq > 0 && key.equals(pair.substring(0, eq))) {
                try {
                    return URLDecoder.decode(pair.substring(eq + 1), StandardCharsets.UTF_8.name());
                } catch (Exception ignored) {}
            }
        }
        return null;
    }

    private static String readStreamToString(InputStream in) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) != -1) {
            baos.write(buf, 0, n);
        }
        return baos.toString(StandardCharsets.UTF_8.name());
    }

    private static void writeHttpHeaders(
        OutputStream out,
        int status,
        String reason,
        String contentType,
        long contentLength,
        String contentRange,
        String acceptRanges
    ) throws IOException {
        StringBuilder h = new StringBuilder();
        h.append("HTTP/1.1 ").append(status).append(' ').append(reason).append("\r\n");
        h.append("Access-Control-Allow-Origin: *\r\n");
        h.append("Access-Control-Allow-Methods: GET,HEAD,OPTIONS\r\n");
        h.append("Access-Control-Allow-Headers: Range,Content-Type,Accept,Origin,If-Range\r\n");
        h.append("Access-Control-Expose-Headers: Content-Length,Content-Range,Accept-Ranges\r\n");
        h.append("Cross-Origin-Resource-Policy: cross-origin\r\n");
        h.append("Content-Type: ").append(contentType).append("\r\n");
        if (contentLength >= 0) {
            h.append("Content-Length: ").append(contentLength).append("\r\n");
        }
        if (contentRange != null && !contentRange.isEmpty()) {
            h.append("Content-Range: ").append(contentRange).append("\r\n");
        }
        if (acceptRanges != null && !acceptRanges.isEmpty()) {
            h.append("Accept-Ranges: ").append(acceptRanges).append("\r\n");
        }
        h.append("Cache-Control: no-store\r\n");
        h.append("Connection: close\r\n\r\n");
        out.write(h.toString().getBytes(StandardCharsets.US_ASCII));
    }

    private static void writeSimpleResponse(OutputStream out, int status, String msg) throws IOException {
        byte[] b = msg.getBytes(StandardCharsets.UTF_8);
        writeHttpHeaders(out, status, "ERR", "text/plain; charset=utf-8", b.length, null, null);
        out.write(b);
        out.flush();
    }

    // ==================== Native Google AdMob (App Open + Interstitial + Rewarded) ====================

    private boolean isDebugBuild() {
        return (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
    }

    private String getEffectiveAppOpenUnitId() {
        if (isDebugBuild()) return TEST_ADMOB_APP_OPEN_ID;
        return admobAppOpenUnitId != null ? admobAppOpenUnitId.trim() : "";
    }

    private String getEffectiveInterstitialUnitId() {
        if (isDebugBuild()) return TEST_ADMOB_INTERSTITIAL_ID;
        return admobInterstitialUnitId;
    }

    private String getEffectiveRewardedUnitId() {
        if (isDebugBuild()) return TEST_ADMOB_REWARDED_ID;
        return admobRewardedUnitId;
    }

    private String getEffectiveBannerUnitId() {
        if (isDebugBuild()) return TEST_ADMOB_BANNER_ID;
        return admobBannerUnitId != null ? admobBannerUnitId.trim() : "";
    }

    private void notifyInlineBannerClosedToJs(final boolean wasShown) {
        mainHandler.post(() -> {
            Bridge bridge = getBridge();
            WebView wv = bridge != null ? bridge.getWebView() : null;
            if (wv != null) {
                wv.evaluateJavascript(
                    "if(window.__openframeOnInlineBannerClosed){window.__openframeOnInlineBannerClosed(" + (wasShown ? "true" : "false") + ");}",
                    null
                );
            }
        });
    }

    private void ensureInlineAdOverlayCreated() {
        if (inlineAdOverlayContainer != null) return;
        ViewGroup contentRoot = findViewById(android.R.id.content);
        if (contentRoot == null) return;

        inlineAdOverlayContainer = new FrameLayout(this);
        GradientDrawable stageBg = new GradientDrawable(
            GradientDrawable.Orientation.TOP_BOTTOM,
            new int[] {
                Color.parseColor("#0D0D14"),
                Color.parseColor("#050507"),
                Color.parseColor("#0A0A10")
            }
        );
        inlineAdOverlayContainer.setBackground(stageBg);
        inlineAdOverlayContainer.setVisibility(View.GONE);
        inlineAdOverlayContainer.setClickable(true);
        inlineAdOverlayContainer.setFocusable(false);

        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setBackgroundColor(Color.TRANSPARENT);

        // Top video-style gradient bar (floating pill: amber AD badge + live countdown timer) — zero overlap on AdView
        LinearLayout topBar = new LinearLayout(this);
        topBar.setOrientation(LinearLayout.HORIZONTAL);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        GradientDrawable topScrim = new GradientDrawable(
            GradientDrawable.Orientation.TOP_BOTTOM,
            new int[] { Color.parseColor("#C2000000"), Color.parseColor("#00000000") }
        );
        topBar.setBackground(topScrim);
        topBar.setPadding(dp(10), dp(4), dp(10), dp(2));

        LinearLayout adPill = new LinearLayout(this);
        adPill.setOrientation(LinearLayout.HORIZONTAL);
        adPill.setGravity(Gravity.CENTER_VERTICAL);
        GradientDrawable adPillBg = new GradientDrawable();
        adPillBg.setColor(Color.parseColor("#B8000000"));
        adPillBg.setCornerRadius(dp(8));
        adPillBg.setStroke(dp(1), Color.parseColor("#33FFFFFF"));
        adPill.setBackground(adPillBg);
        adPill.setPadding(dp(4), dp(3), dp(8), dp(3));

        inlineAdBadgeView = new TextView(this);
        inlineAdBadgeView.setText("AD 1 OF 2");
        inlineAdBadgeView.setTextColor(Color.parseColor("#09090B"));
        inlineAdBadgeView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 9.5f);
        inlineAdBadgeView.setTypeface(null, android.graphics.Typeface.BOLD);
        inlineAdBadgeView.setPadding(dp(6), dp(2), dp(6), dp(2));
        GradientDrawable badgeBg = new GradientDrawable();
        badgeBg.setColor(Color.parseColor("#FACC15"));
        badgeBg.setCornerRadius(dp(4));
        inlineAdBadgeView.setBackground(badgeBg);
        adPill.addView(inlineAdBadgeView);

        inlineAdTimerView = new TextView(this);
        inlineAdTimerView.setText("0:10");
        inlineAdTimerView.setTextColor(Color.parseColor("#F4F4F5"));
        inlineAdTimerView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f);
        inlineAdTimerView.setTypeface(android.graphics.Typeface.MONOSPACE, android.graphics.Typeface.BOLD);
        LinearLayout.LayoutParams timerLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        timerLp.leftMargin = dp(7);
        adPill.addView(inlineAdTimerView, timerLp);

        topBar.addView(adPill);

        View topSpacer = new View(this);
        topBar.addView(topSpacer, new LinearLayout.LayoutParams(0, 1, 1f));

        TextView formatTag = new TextView(this);
        formatTag.setText("Sponsored");
        formatTag.setTextColor(Color.parseColor("#E4E4E7"));
        formatTag.setTextSize(TypedValue.COMPLEX_UNIT_SP, 9.5f);
        formatTag.setTypeface(null, android.graphics.Typeface.BOLD);
        formatTag.setPadding(dp(8), dp(3), dp(8), dp(3));
        GradientDrawable formatBg = new GradientDrawable();
        formatBg.setColor(Color.parseColor("#99000000"));
        formatBg.setCornerRadius(dp(999));
        formatBg.setStroke(dp(1), Color.parseColor("#2EFFFFFF"));
        formatTag.setBackground(formatBg);
        topBar.addView(formatTag);

        column.addView(topBar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(32)));

        // Center video-style cinema stage for the Google AdView (zero overlapping clickable controls — policy compliant)
        inlineAdSlotContainer = new FrameLayout(this);
        inlineAdSlotContainer.setBackgroundColor(Color.TRANSPARENT);
        inlineAdSlotContainer.setPadding(dp(8), dp(2), dp(8), dp(2));

        inlineAdCardFrame = new FrameLayout(this);
        GradientDrawable cardBg = new GradientDrawable();
        cardBg.setColor(Color.parseColor("#0B0B10"));
        cardBg.setCornerRadius(dp(10));
        cardBg.setStroke(dp(1), Color.parseColor("#22FFFFFF"));
        inlineAdCardFrame.setBackground(cardBg);
        inlineAdCardFrame.setClipToOutline(true);
        FrameLayout.LayoutParams cardLp = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        cardLp.gravity = Gravity.CENTER;
        inlineAdSlotContainer.addView(inlineAdCardFrame, cardLp);

        inlineAdLoadingView = new TextView(this);
        inlineAdLoadingView.setText("Starting Sponsored Video...");
        inlineAdLoadingView.setTextColor(Color.parseColor("#E4E4E7"));
        inlineAdLoadingView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f);
        inlineAdLoadingView.setTypeface(null, android.graphics.Typeface.BOLD);
        inlineAdLoadingView.setPadding(dp(14), dp(8), dp(14), dp(8));
        GradientDrawable loadingBg = new GradientDrawable();
        loadingBg.setColor(Color.parseColor("#CC121218"));
        loadingBg.setCornerRadius(dp(999));
        loadingBg.setStroke(dp(1), Color.parseColor("#2EFFFFFF"));
        inlineAdLoadingView.setBackground(loadingBg);
        FrameLayout.LayoutParams loadLp = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        loadLp.gravity = Gravity.CENTER;
        inlineAdSlotContainer.addView(inlineAdLoadingView, loadLp);

        column.addView(
            inlineAdSlotContainer,
            new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
        );

        // Bottom video-style gradient bar (Sponsored pill left + YouTube-style Skip Ad pill right) — zero overlap on AdView
        LinearLayout bottomBar = new LinearLayout(this);
        bottomBar.setOrientation(LinearLayout.HORIZONTAL);
        bottomBar.setGravity(Gravity.CENTER_VERTICAL);
        GradientDrawable bottomScrim = new GradientDrawable(
            GradientDrawable.Orientation.TOP_BOTTOM,
            new int[] { Color.parseColor("#00000000"), Color.parseColor("#CC000000") }
        );
        bottomBar.setBackground(bottomScrim);
        bottomBar.setPadding(dp(10), dp(2), dp(10), dp(4));

        TextView sponsoredLabel = new TextView(this);
        sponsoredLabel.setText("Sponsored · Google Ads");
        sponsoredLabel.setTextColor(Color.parseColor("#F4F4F5"));
        sponsoredLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f);
        sponsoredLabel.setTypeface(null, android.graphics.Typeface.BOLD);
        sponsoredLabel.setPadding(dp(10), dp(4), dp(10), dp(4));
        GradientDrawable spBg = new GradientDrawable();
        spBg.setColor(Color.parseColor("#2BFFFFFF"));
        spBg.setCornerRadius(dp(999));
        spBg.setStroke(dp(1), Color.parseColor("#38FFFFFF"));
        sponsoredLabel.setBackground(spBg);
        bottomBar.addView(sponsoredLabel);

        View bottomSpacer = new View(this);
        bottomBar.addView(bottomSpacer, new LinearLayout.LayoutParams(0, 1, 1f));

        inlineAdSkipBtn = new Button(this);
        inlineAdSkipBtn.setAllCaps(false);
        inlineAdSkipBtn.setText("Skip in 5s");
        inlineAdSkipBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f);
        inlineAdSkipBtn.setTypeface(null, android.graphics.Typeface.BOLD);
        inlineAdSkipBtn.setTextColor(Color.parseColor("#D4D4D8"));
        inlineAdSkipBtn.setPadding(dp(14), dp(0), dp(14), dp(0));
        inlineAdSkipBtn.setMinimumHeight(0);
        inlineAdSkipBtn.setMinHeight(0);
        inlineAdSkipBtn.setMinimumWidth(0);
        inlineAdSkipBtn.setMinWidth(0);
        GradientDrawable skipBg = new GradientDrawable();
        skipBg.setColor(Color.parseColor("#CC09090B"));
        skipBg.setCornerRadius(dp(999));
        skipBg.setStroke(dp(1), Color.parseColor("#59FFFFFF"));
        inlineAdSkipBtn.setBackground(skipBg);
        inlineAdSkipBtn.setEnabled(false);
        inlineAdSkipBtn.setOnClickListener(v -> {
            if (inlineAdElapsedSec >= inlineAdSkipAfterSec) {
                finishInlineBannerAd(true);
            }
        });
        bottomBar.addView(
            inlineAdSkipBtn,
            new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(30))
        );

        column.addView(bottomBar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(38)));

        // Smooth video-style thin amber progress bar along bottom edge
        inlineAdProgressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        inlineAdProgressBar.setMax(1000);
        inlineAdProgressBar.setProgress(0);
        inlineAdProgressBar.setProgressBackgroundTintList(
            android.content.res.ColorStateList.valueOf(Color.parseColor("#33FFFFFF"))
        );
        inlineAdProgressBar.setProgressTintList(
            android.content.res.ColorStateList.valueOf(Color.parseColor("#FACC15"))
        );
        column.addView(inlineAdProgressBar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(3)));

        inlineAdOverlayContainer.addView(
            column,
            new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        );

        contentRoot.addView(inlineAdOverlayContainer, new FrameLayout.LayoutParams(1, 1));
    }

    private void positionInlineAdOverlay(
        float cssLeft,
        float cssTop,
        float cssWidth,
        float cssHeight,
        float viewportWidth,
        float viewportHeight,
        boolean visible
    ) {
        ensureInlineAdOverlayCreated();
        if (inlineAdOverlayContainer == null) return;
        if (!visible || cssWidth < 20f || cssHeight < 20f) {
            inlineAdOverlayContainer.setVisibility(View.GONE);
            return;
        }

        Bridge capBridge = getBridge();
        WebView mainWv = capBridge != null ? capBridge.getWebView() : null;
        View contentRoot = findViewById(android.R.id.content);
        if (mainWv == null || contentRoot == null) return;

        int[] wvLoc = new int[2];
        int[] rootLoc = new int[2];
        mainWv.getLocationInWindow(wvLoc);
        contentRoot.getLocationInWindow(rootLoc);

        int offsetX = wvLoc[0] - rootLoc[0];
        int offsetY = wvLoc[1] - rootLoc[1];
        float scaleX = viewportWidth > 0 ? ((float) mainWv.getWidth() / viewportWidth) : 1f;
        float scaleY = viewportHeight > 0 ? ((float) mainWv.getHeight() / viewportHeight) : 1f;

        int left = offsetX + Math.round(cssLeft * scaleX);
        int top = offsetY + Math.round(cssTop * scaleY);
        int width = Math.max(1, Math.round(cssWidth * scaleX));
        int height = Math.max(1, Math.round(cssHeight * scaleY));

        FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) inlineAdOverlayContainer.getLayoutParams();
        lp.leftMargin = left;
        lp.topMargin = top;
        lp.width = width;
        lp.height = height;
        inlineAdOverlayContainer.setLayoutParams(lp);
        inlineAdOverlayContainer.setVisibility(View.VISIBLE);
        inlineAdOverlayContainer.bringToFront();
    }

    private void updateInlineAdHud() {
        if (inlineAdTimerView != null) {
            int rem = Math.max(0, inlineAdDurationSec - inlineAdElapsedSec);
            inlineAdTimerView.setText(String.format(Locale.US, "0:%02d", rem));
        }
        if (inlineAdSkipBtn != null) {
            int skipRem = Math.max(0, inlineAdSkipAfterSec - inlineAdElapsedSec);
            if (skipRem > 0) {
                inlineAdSkipBtn.setEnabled(false);
                inlineAdSkipBtn.setText("Skip in " + skipRem + "s");
                inlineAdSkipBtn.setTextColor(Color.parseColor("#D4D4D8"));
                GradientDrawable waitingBg = new GradientDrawable();
                waitingBg.setColor(Color.parseColor("#B809090B"));
                waitingBg.setCornerRadius(dp(999));
                waitingBg.setStroke(dp(1), Color.parseColor("#38FFFFFF"));
                inlineAdSkipBtn.setBackground(waitingBg);
            } else {
                inlineAdSkipBtn.setEnabled(true);
                int leftCount = Math.max(0, inlineAdTotal - inlineAdIndex);
                inlineAdSkipBtn.setText(leftCount > 0 ? ("Next Ad (" + leftCount + " left) \u25B8|") : "Skip Ad \u25B8|");
                inlineAdSkipBtn.setTextColor(Color.parseColor("#FFFFFF"));
                GradientDrawable readyBg = new GradientDrawable();
                readyBg.setColor(Color.parseColor("#E609090B"));
                readyBg.setCornerRadius(dp(999));
                readyBg.setStroke(dp(1), Color.parseColor("#80FFFFFF"));
                inlineAdSkipBtn.setBackground(readyBg);
            }
        }
    }

    private void finishInlineBannerAd(final boolean wasShown) {
        final boolean notify = inlineAdShowing;
        hideInlineBannerAdInternal();
        if (notify) {
            notifyInlineBannerClosedToJs(wasShown);
        }
    }

    private void hideInlineBannerAdInternal() {
        inlineAdShowing = false;
        inlineAdLoaded = false;
        mainHandler.removeCallbacks(inlineAdTickRunnable);
        mainHandler.removeCallbacks(inlineAdProgressRunnable);
        if (inlineAdView != null) {
            try {
                if (inlineAdCardFrame != null) {
                    inlineAdCardFrame.removeView(inlineAdView);
                } else if (inlineAdSlotContainer != null) {
                    inlineAdSlotContainer.removeView(inlineAdView);
                }
                inlineAdView.destroy();
            } catch (Exception ignored) {
            }
            inlineAdView = null;
        }
        if (inlineAdCardFrame != null) {
            inlineAdCardFrame.animate().cancel();
            inlineAdCardFrame.setAlpha(0f);
            inlineAdCardFrame.setScaleX(0.97f);
            inlineAdCardFrame.setScaleY(0.97f);
        }
        if (inlineAdProgressBar != null) {
            inlineAdProgressBar.setProgress(0);
        }
        if (inlineAdOverlayContainer != null) {
            inlineAdOverlayContainer.setVisibility(View.GONE);
        }
    }

    private void notifyNativeAdVisibilityToJs(final boolean showing) {
        isAnyFullscreenAdShowing = showing;
        mainHandler.post(() -> {
            Bridge bridge = getBridge();
            WebView wv = bridge != null ? bridge.getWebView() : null;
            if (wv != null) {
                wv.evaluateJavascript(
                    "if(window.__openframeOnNativeAdVisibilityChange){window.__openframeOnNativeAdVisibilityChange(" + (showing ? "true" : "false") + ");}",
                    null
                );
            }
        });
    }

    private void notifyAdmobClosedToJs(final boolean wasShown) {
        mainHandler.post(() -> {
            Bridge bridge = getBridge();
            WebView wv = bridge != null ? bridge.getWebView() : null;
            if (wv != null) {
                wv.evaluateJavascript(
                    "if(window.__openframeOnAdmobClosed){window.__openframeOnAdmobClosed(" + (wasShown ? "true" : "false") + ");}",
                    null
                );
            }
        });
    }

    private void notifyAdmobRewardedClosedToJs(final boolean wasShown, final boolean earned) {
        mainHandler.post(() -> {
            Bridge bridge = getBridge();
            WebView wv = bridge != null ? bridge.getWebView() : null;
            if (wv != null) {
                wv.evaluateJavascript(
                    "if(window.__openframeOnAdmobRewardedClosed){window.__openframeOnAdmobRewardedClosed(" + (wasShown ? "true" : "false") + "," + (earned ? "true" : "false") + ");}",
                    null
                );
            }
        });
    }

    private boolean isAppOpenAdAvailable() {
        if (admobAppOpenAd == null) return false;
        long ageMs = System.currentTimeMillis() - admobAppOpenLoadTimeMs;
        return ageMs < ADMOB_APP_OPEN_MAX_AGE_MS;
    }

    private boolean isAppOpenCooldownElapsed() {
        return lastAdmobAppOpenShownMs == 0L ||
            (System.currentTimeMillis() - lastAdmobAppOpenShownMs) >= ADMOB_APP_OPEN_COOLDOWN_MS;
    }

    private void loadAdmobAppOpenInternal() {
        if (!admobSdkInitialized || admobAppOpenLoading || isAppOpenAdAvailable()) return;
        final String unitId = getEffectiveAppOpenUnitId();
        if (unitId == null || !unitId.matches("^ca-app-pub-\\d{10,20}/\\d{6,16}$")) {
            admobAppOpenStatusText = "App Open ID not set";
            return;
        }
        admobAppOpenLoading = true;
        admobAppOpenStatusText = isDebugBuild() ? "Loading Test App Open..." : "Loading App Open...";
        AdRequest adRequest = new AdRequest.Builder().build();
        AppOpenAd.load(
            this,
            unitId,
            adRequest,
            new AppOpenAdLoadCallback() {
                @Override
                public void onAdLoaded(@NonNull AppOpenAd appOpenAd) {
                    admobAppOpenLoading = false;
                    admobAppOpenRetryCount = 0;
                    admobAppOpenAd = appOpenAd;
                    admobAppOpenLoadTimeMs = System.currentTimeMillis();
                    admobAppOpenStatusText = isDebugBuild() ? "Test App Open Ready" : "App Open Ready";
                    appOpenAd.setFullScreenContentCallback(new FullScreenContentCallback() {
                        @Override
                        public void onAdShowedFullScreenContent() {
                            notifyNativeAdVisibilityToJs(true);
                        }

                        @Override
                        public void onAdDismissedFullScreenContent() {
                            admobAppOpenAd = null;
                            notifyNativeAdVisibilityToJs(false);
                            loadAdmobAppOpenInternal();
                        }

                        @Override
                        public void onAdFailedToShowFullScreenContent(@NonNull AdError adError) {
                            admobAppOpenAd = null;
                            admobAppOpenStatusText = "App Open show failed (" + adError.getCode() + ")";
                            notifyNativeAdVisibilityToJs(false);
                            loadAdmobAppOpenInternal();
                        }
                    });
                    // App Open ads disabled by request: ads show only when user clicks a movie.
                }

                @Override
                public void onAdFailedToLoad(@NonNull LoadAdError loadAdError) {
                    admobAppOpenLoading = false;
                    admobAppOpenAd = null;
                    admobAppOpenStatusText = "No App Open yet (code " + loadAdError.getCode() + ")";
                    if (admobAppOpenRetryCount < ADMOB_MAX_RETRY_ATTEMPTS) {
                        admobAppOpenRetryCount += 1;
                        long delayMs = admobAppOpenRetryCount * 20_000L;
                        mainHandler.postDelayed(MainActivity.this::loadAdmobAppOpenInternal, delayMs);
                    }
                }
            }
        );
    }

    private void maybeShowAppOpenAd() {
        // App Open ads intentionally disabled: show ads only when a movie is clicked.
    }

    private void loadAdmobInterstitialInternal() {
        if (!admobSdkInitialized || admobLoading || admobInterstitialAd != null) return;
        final String unitId = getEffectiveInterstitialUnitId();
        if (unitId == null || !unitId.matches("^ca-app-pub-\\d{10,20}/\\d{6,16}$")) return;
        admobLoading = true;
        admobStatusText = isDebugBuild() ? "Loading Test Interstitial..." : "Loading AdMob ad...";
        AdRequest adRequest = new AdRequest.Builder().build();
        InterstitialAd.load(
            this,
            unitId,
            adRequest,
            new InterstitialAdLoadCallback() {
                @Override
                public void onAdLoaded(@NonNull InterstitialAd interstitialAd) {
                    admobLoading = false;
                    admobRetryCount = 0;
                    admobInterstitialAd = interstitialAd;
                    admobStatusText = isDebugBuild() ? "Ready (Test AdMob ad loaded)" : "Ready (Live AdMob ad loaded)";
                    interstitialAd.setFullScreenContentCallback(new FullScreenContentCallback() {
                        @Override
                        public void onAdShowedFullScreenContent() {
                            notifyNativeAdVisibilityToJs(true);
                        }

                        @Override
                        public void onAdDismissedFullScreenContent() {
                            admobInterstitialAd = null;
                            notifyNativeAdVisibilityToJs(false);
                            notifyAdmobClosedToJs(true);
                            admobRetryCount = 0;
                            loadAdmobInterstitialInternal();
                        }

                        @Override
                        public void onAdFailedToShowFullScreenContent(@NonNull AdError adError) {
                            admobInterstitialAd = null;
                            admobStatusText = "Show failed (" + adError.getCode() + "): " + adError.getMessage();
                            notifyNativeAdVisibilityToJs(false);
                            notifyAdmobClosedToJs(false);
                            admobRetryCount = 0;
                            loadAdmobInterstitialInternal();
                        }
                    });
                    if (pendingShowInterstitial && !isAnyFullscreenAdShowing) {
                        pendingShowInterstitial = false;
                        mainHandler.removeCallbacks(pendingInterstitialTimeoutRunnable);
                        lastAdmobShownMs = System.currentTimeMillis();
                        notifyNativeAdVisibilityToJs(true);
                        interstitialAd.show(MainActivity.this);
                    }
                }

                @Override
                public void onAdFailedToLoad(@NonNull LoadAdError loadAdError) {
                    admobLoading = false;
                    admobInterstitialAd = null;
                    admobStatusText = "No ad yet (code " + loadAdError.getCode() + "): " + loadAdError.getMessage();
                    if (pendingShowInterstitial) {
                        pendingShowInterstitial = false;
                        mainHandler.removeCallbacks(pendingInterstitialTimeoutRunnable);
                        notifyAdmobClosedToJs(false);
                    }
                    if (admobRetryCount < ADMOB_MAX_RETRY_ATTEMPTS) {
                        admobRetryCount += 1;
                        long delayMs = Math.min(45_000L, admobRetryCount * 10_000L);
                        mainHandler.postDelayed(MainActivity.this::loadAdmobInterstitialInternal, delayMs);
                    }
                }
            }
        );
    }

    private void loadAdmobRewardedInternal() {
        if (!admobSdkInitialized || admobRewardedLoading || admobRewardedAd != null) return;
        final String unitId = getEffectiveRewardedUnitId();
        if (unitId == null || !unitId.matches("^ca-app-pub-\\d{10,20}/\\d{6,16}$")) return;
        admobRewardedLoading = true;
        admobRewardedStatusText = isDebugBuild() ? "Loading Test Rewarded Video..." : "Loading Rewarded Video...";
        AdRequest adRequest = new AdRequest.Builder().build();
        RewardedAd.load(
            this,
            unitId,
            adRequest,
            new RewardedAdLoadCallback() {
                @Override
                public void onAdLoaded(@NonNull RewardedAd rewardedAd) {
                    admobRewardedLoading = false;
                    admobRewardedRetryCount = 0;
                    admobRewardedAd = rewardedAd;
                    admobRewardedStatusText = isDebugBuild() ? "Test Video Ready" : "Rewarded Video Ready";
                }

                @Override
                public void onAdFailedToLoad(@NonNull LoadAdError loadAdError) {
                    admobRewardedLoading = false;
                    admobRewardedAd = null;
                    admobRewardedStatusText = "No video yet (code " + loadAdError.getCode() + ")";
                    if (admobRewardedRetryCount < ADMOB_MAX_RETRY_ATTEMPTS) {
                        admobRewardedRetryCount += 1;
                        long delayMs = admobRewardedRetryCount * 15_000L;
                        mainHandler.postDelayed(MainActivity.this::loadAdmobRewardedInternal, delayMs);
                    }
                }
            }
        );
    }

    private boolean isAdmobCooldownElapsed() {
        return lastAdmobShownMs == 0L || (System.currentTimeMillis() - lastAdmobShownMs) >= ADMOB_INTERSTITIAL_COOLDOWN_MS;
    }

    // ==================== JS <-> Native Android Bridge ====================

    public class OpenFrameNativeBridge {
        @JavascriptInterface
        public String consumePendingDeepLink() {
            String link = pendingDeepLink;
            pendingDeepLink = null;
            return link != null ? link : "";
        }

        @JavascriptInterface
        public boolean hasAdmobEngine() {
            return true;
        }

        @JavascriptInterface
        public boolean isDebugAdMode() {
            return isDebugBuild();
        }

        @JavascriptInterface
        public void setAdmobAppOpenId(final String unitId) {
            if (isDebugBuild()) return;
            final String clean = unitId != null ? unitId.trim() : "";
            if (!clean.isEmpty() && !clean.matches("^ca-app-pub-\\d{10,20}/\\d{6,16}$")) return;
            if (!clean.equals(admobAppOpenUnitId)) {
                admobAppOpenUnitId = clean;
                runOnUiThread(() -> {
                    admobAppOpenAd = null;
                    admobAppOpenLoading = false;
                    admobAppOpenRetryCount = 0;
                    loadAdmobAppOpenInternal();
                });
            }
        }

        @JavascriptInterface
        public void setAdmobInterstitialId(final String unitId) {
            if (isDebugBuild() || unitId == null) return;
            final String clean = unitId.trim();
            if (!clean.matches("^ca-app-pub-\\d{10,20}/\\d{6,16}$")) return;
            if (!clean.equals(admobInterstitialUnitId)) {
                admobInterstitialUnitId = clean;
                runOnUiThread(() -> {
                    admobInterstitialAd = null;
                    admobLoading = false;
                    admobRetryCount = 0;
                    loadAdmobInterstitialInternal();
                });
            }
        }

        @JavascriptInterface
        public void setAdmobRewardedId(final String unitId) {
            if (isDebugBuild() || unitId == null) return;
            final String clean = unitId.trim();
            if (!clean.matches("^ca-app-pub-\\d{10,20}/\\d{6,16}$")) return;
            if (!clean.equals(admobRewardedUnitId)) {
                admobRewardedUnitId = clean;
                runOnUiThread(() -> {
                    admobRewardedAd = null;
                    admobRewardedLoading = false;
                    admobRewardedRetryCount = 0;
                    loadAdmobRewardedInternal();
                });
            }
        }

        @JavascriptInterface
        public void setAdmobBannerId(final String unitId) {
            if (unitId == null) return;
            final String clean = unitId.trim();
            if (!clean.isEmpty() && !clean.matches("^ca-app-pub-\\d{10,20}/\\d{6,16}$")) return;
            admobBannerUnitId = clean;
        }

        @JavascriptInterface
        public boolean showInlineBannerAd(
            final float cssLeft,
            final float cssTop,
            final float cssWidth,
            final float cssHeight,
            final float viewportWidth,
            final float viewportHeight,
            final int adIndex,
            final int adTotal,
            final int durationSec,
            final int skipAfterSec,
            final String badgeLabel
        ) {
            final String unitId = getEffectiveBannerUnitId();
            if (unitId == null || unitId.isEmpty() || isAnyFullscreenAdShowing) {
                return false;
            }
            runOnUiThread(() -> {
                hideInlineBannerAdInternal();
                ensureInlineAdOverlayCreated();
                if (inlineAdOverlayContainer == null || inlineAdSlotContainer == null) {
                    notifyInlineBannerClosedToJs(false);
                    return;
                }

                inlineAdIndex = Math.max(1, adIndex);
                inlineAdTotal = Math.max(1, adTotal);
                inlineAdDurationSec = Math.max(5, Math.min(30, durationSec));
                inlineAdSkipAfterSec = Math.max(3, Math.min(inlineAdDurationSec, skipAfterSec));
                inlineAdElapsedSec = 0;
                inlineAdShowing = true;
                inlineAdLoaded = false;

                if (inlineAdBadgeView != null) {
                    String label = (badgeLabel != null && !badgeLabel.trim().isEmpty())
                        ? badgeLabel.trim().toUpperCase(Locale.US)
                        : (inlineAdTotal > 1 ? ("AD " + inlineAdIndex + " OF " + inlineAdTotal) : "AD");
                    inlineAdBadgeView.setText(label);
                }
                if (inlineAdLoadingView != null) {
                    inlineAdLoadingView.setVisibility(View.VISIBLE);
                }
                updateInlineAdHud();
                positionInlineAdOverlay(cssLeft, cssTop, cssWidth, cssHeight, viewportWidth, viewportHeight, true);

                // Choose best Google AdMob size using real screen dp (accounts for CSS viewport width=680 scaling)
                float density = getResources().getDisplayMetrics().density;
                if (density <= 0f) density = 1f;
                Bridge sizeBridge = getBridge();
                WebView sizeWv = sizeBridge != null ? sizeBridge.getWebView() : null;
                float scaleX = (sizeWv != null && viewportWidth > 0f && sizeWv.getWidth() > 0)
                    ? ((float) sizeWv.getWidth() / viewportWidth)
                    : 1f;
                float scaleY = (sizeWv != null && viewportHeight > 0f && sizeWv.getHeight() > 0)
                    ? ((float) sizeWv.getHeight() / viewportHeight)
                    : 1f;
                int slotWidthDp = Math.max(120, Math.round((cssWidth * scaleX) / density));
                int totalHeightDp = Math.max(80, Math.round((cssHeight * scaleY) / density));
                int slotHeightDp = Math.max(50, totalHeightDp - 74);
                final AdSize chosenSize;
                if (slotHeightDp >= 250 && slotWidthDp >= 300) {
                    chosenSize = AdSize.MEDIUM_RECTANGLE;
                } else if (slotHeightDp >= 100 && slotWidthDp >= 320) {
                    chosenSize = AdSize.LARGE_BANNER;
                } else if (slotWidthDp >= 468 && slotHeightDp >= 60) {
                    chosenSize = AdSize.FULL_BANNER;
                } else {
                    chosenSize = AdSize.BANNER;
                }

                final Runnable loadBanner = () -> {
                    if (!inlineAdShowing || inlineAdSlotContainer == null) return;
                    try {
                        AdView adView = new AdView(MainActivity.this);
                        adView.setAdUnitId(unitId);
                        adView.setAdSize(chosenSize);
                        adView.setAdListener(new AdListener() {
                            @Override
                            public void onAdLoaded() {
                                if (!inlineAdShowing) return;
                                inlineAdLoaded = true;
                                inlineAdStartMs = System.currentTimeMillis();
                                if (inlineAdLoadingView != null) {
                                    inlineAdLoadingView.setVisibility(View.GONE);
                                }
                                if (inlineAdCardFrame != null) {
                                    inlineAdCardFrame.setAlpha(0f);
                                    inlineAdCardFrame.setScaleX(0.97f);
                                    inlineAdCardFrame.setScaleY(0.97f);
                                    inlineAdCardFrame.animate()
                                        .alpha(1f)
                                        .scaleX(1f)
                                        .scaleY(1f)
                                        .setDuration(240L)
                                        .start();
                                }
                                mainHandler.removeCallbacks(inlineAdTickRunnable);
                                mainHandler.removeCallbacks(inlineAdProgressRunnable);
                                mainHandler.post(inlineAdProgressRunnable);
                                mainHandler.postDelayed(inlineAdTickRunnable, 1_000L);
                            }

                            @Override
                            public void onAdFailedToLoad(@NonNull LoadAdError loadAdError) {
                                if (!inlineAdShowing) return;
                                finishInlineBannerAd(false);
                            }
                        });
                        inlineAdView = adView;
                        FrameLayout.LayoutParams adLp = new FrameLayout.LayoutParams(
                            ViewGroup.LayoutParams.WRAP_CONTENT,
                            ViewGroup.LayoutParams.WRAP_CONTENT
                        );
                        adLp.gravity = Gravity.CENTER;
                        if (inlineAdCardFrame != null) {
                            inlineAdCardFrame.addView(adView, adLp);
                        } else {
                            inlineAdSlotContainer.addView(adView, adLp);
                        }
                        adView.loadAd(new AdRequest.Builder().build());

                        // Timeout quickly if AdView never responds (e.g. Private DNS block)
                        mainHandler.postDelayed(() -> {
                            if (inlineAdShowing && !inlineAdLoaded) {
                                finishInlineBannerAd(false);
                            }
                        }, 6_500L);
                    } catch (Exception ignored) {
                        finishInlineBannerAd(false);
                    }
                };

                if (!admobSdkInitialized) {
                    try {
                        MobileAds.initialize(MainActivity.this, initializationStatus ->
                            runOnUiThread(() -> {
                                admobSdkInitialized = true;
                                loadBanner.run();
                            })
                        );
                    } catch (Exception ignored) {
                        finishInlineBannerAd(false);
                    }
                } else {
                    loadBanner.run();
                }
            });
            return true;
        }

        @JavascriptInterface
        public void updateInlineBannerBounds(
            final float cssLeft,
            final float cssTop,
            final float cssWidth,
            final float cssHeight,
            final float viewportWidth,
            final float viewportHeight,
            final boolean visible
        ) {
            runOnUiThread(() -> {
                if (!inlineAdShowing) return;
                positionInlineAdOverlay(cssLeft, cssTop, cssWidth, cssHeight, viewportWidth, viewportHeight, visible);
            });
        }

        @JavascriptInterface
        public void hideInlineBannerAd() {
            runOnUiThread(MainActivity.this::hideInlineBannerAdInternal);
        }

        @JavascriptInterface
        public String getAdmobStatus() {
            String modeTag = isDebugBuild() ? "[TEST] " : "[LIVE] ";
            String videoPart = admobRewardedAd != null ? "Video Ready" : admobRewardedStatusText;
            String interPart = admobInterstitialAd != null
                ? (isAdmobCooldownElapsed() ? "Interstitial Ready" : "Cooldown active")
                : admobStatusText;
            String openPart = isAppOpenAdAvailable() ? "AppOpen Ready" : admobAppOpenStatusText;
            return modeTag + videoPart + " | " + interPart + " | " + openPart;
        }

        @JavascriptInterface
        public boolean isAdmobInterstitialReady() {
            return admobInterstitialAd != null && isAdmobCooldownElapsed() && !isAnyFullscreenAdShowing;
        }

        @JavascriptInterface
        public boolean isAdmobRewardedReady() {
            return admobRewardedAd != null && !isAnyFullscreenAdShowing;
        }

        @JavascriptInterface
        public boolean showAdmobRewarded() {
            if (admobRewardedAd == null || isAnyFullscreenAdShowing) {
                runOnUiThread(MainActivity.this::loadAdmobRewardedInternal);
                notifyAdmobRewardedClosedToJs(false, false);
                return false;
            }
            runOnUiThread(() -> {
                final RewardedAd ad = admobRewardedAd;
                if (ad == null || isAnyFullscreenAdShowing) {
                    notifyAdmobRewardedClosedToJs(false, false);
                    return;
                }
                final boolean[] rewardEarned = { false };
                ad.setFullScreenContentCallback(new FullScreenContentCallback() {
                    @Override
                    public void onAdShowedFullScreenContent() {
                        notifyNativeAdVisibilityToJs(true);
                    }

                    @Override
                    public void onAdDismissedFullScreenContent() {
                        admobRewardedAd = null;
                        notifyNativeAdVisibilityToJs(false);
                        notifyAdmobRewardedClosedToJs(true, rewardEarned[0]);
                        loadAdmobRewardedInternal();
                    }

                    @Override
                    public void onAdFailedToShowFullScreenContent(@NonNull AdError adError) {
                        admobRewardedAd = null;
                        admobRewardedStatusText = "Video show failed (" + adError.getCode() + ")";
                        notifyNativeAdVisibilityToJs(false);
                        notifyAdmobRewardedClosedToJs(false, false);
                        loadAdmobRewardedInternal();
                    }
                });
                lastAdmobShownMs = System.currentTimeMillis();
                notifyNativeAdVisibilityToJs(true);
                ad.show(MainActivity.this, rewardItem -> rewardEarned[0] = true);
            });
            return true;
        }

        @JavascriptInterface
        public boolean showAdmobInterstitial() {
            return showAdmobInterstitialPod(false);
        }

        @JavascriptInterface
        public boolean showAdmobInterstitialPod(final boolean ignoreCooldown) {
            if (isAnyFullscreenAdShowing) {
                notifyAdmobClosedToJs(false);
                return false;
            }
            final boolean cooldownOk = ignoreCooldown || isAdmobCooldownElapsed();
            if (admobInterstitialAd != null && cooldownOk) {
                runOnUiThread(() -> {
                    if (admobInterstitialAd != null && !isAnyFullscreenAdShowing) {
                        pendingShowInterstitial = false;
                        mainHandler.removeCallbacks(pendingInterstitialTimeoutRunnable);
                        lastAdmobShownMs = System.currentTimeMillis();
                        notifyNativeAdVisibilityToJs(true);
                        admobInterstitialAd.show(MainActivity.this);
                    } else {
                        notifyAdmobClosedToJs(false);
                    }
                });
                return true;
            }
            if (!cooldownOk) {
                notifyAdmobClosedToJs(false);
                return false;
            }
            // Ad not ready in RAM yet: kick off load and wait up to 8s instead of failing immediately
            runOnUiThread(() -> {
                if (isAnyFullscreenAdShowing) {
                    notifyAdmobClosedToJs(false);
                    return;
                }
                pendingShowInterstitial = true;
                mainHandler.removeCallbacks(pendingInterstitialTimeoutRunnable);
                mainHandler.postDelayed(pendingInterstitialTimeoutRunnable, ADMOB_PENDING_SHOW_TIMEOUT_MS);
                if (!admobSdkInitialized) {
                    try {
                        MobileAds.initialize(MainActivity.this, initializationStatus ->
                            runOnUiThread(() -> {
                                admobSdkInitialized = true;
                                admobRetryCount = 0;
                                loadAdmobInterstitialInternal();
                            })
                        );
                    } catch (Exception ignored) {
                        pendingShowInterstitial = false;
                        mainHandler.removeCallbacks(pendingInterstitialTimeoutRunnable);
                        notifyAdmobClosedToJs(false);
                    }
                } else {
                    admobRetryCount = 0;
                    loadAdmobInterstitialInternal();
                }
            });
            return true;
        }

        @JavascriptInterface
        public void setImmersiveMode(final boolean enabled) {
            runOnUiThread(() -> applyCinemaWindowChrome(enabled));
        }

        @JavascriptInterface
        public void setDesktopMode(final boolean enabled) {
            runOnUiThread(() -> {
                Bridge bridge = getBridge();
                WebView wv = bridge != null ? bridge.getWebView() : null;
                if (wv == null) return;
                WebSettings ws = wv.getSettings();
                ws.setUseWideViewPort(true);
                ws.setLoadWithOverviewMode(true);
                ws.setSupportZoom(false);
                ws.setBuiltInZoomControls(false);
                ws.setDisplayZoomControls(false);
                ws.setTextZoom(100);
                wv.setInitialScale(0);
            });
        }

        @JavascriptInterface
        public boolean isSystemPipSupported() {
            return MainActivity.this.isSystemPipSupportedInternal();
        }

        @JavascriptInterface
        public void setPlaybackActiveForPip(final boolean active) {
            activePlaybackForPip = active;
            runOnUiThread(() -> updateAutoPipParams());
        }

        @JavascriptInterface
        public boolean enterSystemPipMode() {
            if (!isSystemPipSupportedInternal()) return false;
            runOnUiThread(() -> enterSystemPipInternal());
            return true;
        }

        @JavascriptInterface
        public boolean hasYoutubeEngine() {
            return true;
        }

        @JavascriptInterface
        public boolean supportsOtaBundle() {
            return true;
        }

        @JavascriptInterface
        public int getOtaBuildNumber() {
            return getInstalledOtaBuild();
        }

        @JavascriptInterface
        public String getOtaVersion() {
            return getSharedPreferences(OTA_PREFS_NAME, Context.MODE_PRIVATE)
                .getString(OTA_KEY_VERSION, "");
        }

        @JavascriptInterface
        public void downloadAndApplyOta(
            final String manifestUrl,
            final int targetBuild,
            final String targetVersion
        ) {
            startOtaDownload(manifestUrl, targetBuild, targetVersion);
        }

        @JavascriptInterface
        public String getLocalStreamBaseUrl() {
            return localProxyPort > 0 ? ("http://127.0.0.1:" + localProxyPort) : "";
        }

        @JavascriptInterface
        public void openYoutubePlayer(
            final String videoId,
            final float left,
            final float top,
            final float width,
            final float height,
            final float viewportWidth,
            final float viewportHeight,
            final boolean isFullDisplay,
            final boolean fillCover
        ) {
            runOnUiThread(() -> {
                if (videoId == null || videoId.trim().isEmpty()) return;
                ensureYoutubeOverlayCreated();
                if (ytWebView == null) return;
                ytActive = true;
                ytLoginMode = false;
                ytBrowserMode = false;
                ytFillCover = fillCover;
                String cleanId = videoId.trim();
                boolean changed = !cleanId.equals(currentYoutubeVideoId);
                currentYoutubeVideoId = cleanId;
                ytWebView.onResume();
                positionYoutubeOverlay(
                    left,
                    top,
                    width,
                    height,
                    viewportWidth,
                    viewportHeight,
                    true,
                    isFullDisplay
                );
                if (changed) {
                    ytWebView.loadUrl("https://m.youtube.com/watch?v=" + Uri.encode(cleanId));
                } else {
                    ytWebView.evaluateJavascript(buildYoutubeTheaterScript(), null);
                }
            });
        }

        @JavascriptInterface
        public void updateYoutubeBounds(
            final float left,
            final float top,
            final float width,
            final float height,
            final float viewportWidth,
            final float viewportHeight,
            final boolean visible,
            final boolean isFullDisplay,
            final boolean fillCover
        ) {
            runOnUiThread(() -> {
                if (!ytActive && !ytLoginMode && !ytBrowserMode) return;
                if (ytBrowserMode || ytLoginMode) return;
                ytFillCover = fillCover;
                if (ytWebView != null && ytActive) {
                    ytWebView.evaluateJavascript(buildYoutubeTheaterScript(), null);
                }
                positionYoutubeOverlay(
                    left,
                    top,
                    width,
                    height,
                    viewportWidth,
                    viewportHeight,
                    visible,
                    isFullDisplay
                );
            });
        }

        @JavascriptInterface
        public void closeYoutubePlayer() {
            runOnUiThread(() -> closeYoutubeOverlayInternal());
        }

        @JavascriptInterface
        public void openYoutubeLogin() {
            runOnUiThread(() -> {
                ensureYoutubeOverlayCreated();
                if (ytWebView == null) return;
                ytActive = true;
                ytLoginMode = true;
                ytBrowserMode = false;
                ytWebView.onResume();
                View contentRoot = findViewById(android.R.id.content);
                int w = contentRoot != null ? contentRoot.getWidth() : getResources().getDisplayMetrics().widthPixels;
                int h = contentRoot != null ? contentRoot.getHeight() : getResources().getDisplayMetrics().heightPixels;
                FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) ytOverlayContainer.getLayoutParams();
                lp.leftMargin = 0;
                lp.topMargin = 0;
                lp.width = w;
                lp.height = h;
                ytOverlayContainer.setLayoutParams(lp);
                ytOverlayContainer.setVisibility(View.VISIBLE);
                ytOverlayContainer.bringToFront();
                if (ytFloatingBackBtn != null) {
                    ytFloatingBackBtn.setVisibility(View.VISIBLE);
                    ytFloatingBackBtn.setText("← Done · Back to CinePulse");
                }
                ytWebView.loadUrl("https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fm.youtube.com");
            });
        }

        @JavascriptInterface
        public void openFullYoutubeBackup(final String queryOrVideoId) {
            runOnUiThread(() -> {
                ensureYoutubeOverlayCreated();
                if (ytWebView == null) return;
                ytActive = true;
                ytLoginMode = false;
                ytBrowserMode = true;
                ytWebView.onResume();
                View contentRoot = findViewById(android.R.id.content);
                int w = contentRoot != null ? contentRoot.getWidth() : getResources().getDisplayMetrics().widthPixels;
                int h = contentRoot != null ? contentRoot.getHeight() : getResources().getDisplayMetrics().heightPixels;
                FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) ytOverlayContainer.getLayoutParams();
                lp.leftMargin = 0;
                lp.topMargin = 0;
                lp.width = w;
                lp.height = h;
                ytOverlayContainer.setLayoutParams(lp);
                ytOverlayContainer.setVisibility(View.VISIBLE);
                ytOverlayContainer.bringToFront();
                if (ytFloatingBackBtn != null) {
                    ytFloatingBackBtn.setVisibility(View.VISIBLE);
                    ytFloatingBackBtn.setText("← Back to CinePulse");
                }
                String clean = queryOrVideoId != null ? queryOrVideoId.trim() : "";
                String targetUrl = clean.matches("^[a-zA-Z0-9_-]{11}$")
                    ? "https://m.youtube.com/watch?v=" + Uri.encode(clean)
                    : !clean.isEmpty()
                    ? "https://m.youtube.com/results?search_query=" + Uri.encode(clean)
                    : "https://m.youtube.com/";
                ytWebView.loadUrl(targetUrl);
            });
        }

        @JavascriptInterface
        public void launchExternalYoutubeApp(final String videoId) {
            runOnUiThread(() -> {
                String clean = videoId != null ? videoId.trim() : "";
                try {
                    Intent appIntent = clean.matches("^[a-zA-Z0-9_-]{11}$")
                        ? new Intent(Intent.ACTION_VIEW, Uri.parse("vnd.youtube:" + clean))
                        : !clean.isEmpty()
                        ? new Intent(
                            Intent.ACTION_VIEW,
                            Uri.parse("https://m.youtube.com/results?search_query=" + Uri.encode(clean))
                        )
                        : new Intent(Intent.ACTION_VIEW, Uri.parse("https://m.youtube.com/"));
                    startActivity(appIntent);
                } catch (Exception ignored) {
                    try {
                        Intent webIntent = new Intent(
                            Intent.ACTION_VIEW,
                            Uri.parse(
                                clean.matches("^[a-zA-Z0-9_-]{11}$")
                                    ? "https://m.youtube.com/watch?v=" + Uri.encode(clean)
                                    : "https://m.youtube.com/"
                            )
                        );
                        startActivity(webIntent);
                    } catch (Exception ignored2) {}
                }
            });
        }
    }

    @SuppressLint("JavascriptInterface")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        verifyOrRecoverOtaBundleBeforeLoad();
        startLocalStreamServer();
        super.onCreate(savedInstanceState);
        captureIncomingDeepLink(getIntent(), false);
        applyCinemaWindowChrome(false);
        try {
            MobileAds.initialize(this, initializationStatus ->
                runOnUiThread(() -> {
                    admobSdkInitialized = true;
                    // App Open ad preload disabled so no ad appears when opening the app.
                    loadAdmobInterstitialInternal();
                    loadAdmobRewardedInternal();
                })
            );
        } catch (Exception ignored) {}

        Bridge capBridge = getBridge();
        if (capBridge == null) return;

        final WebView webView = capBridge.getWebView();
        if (webView != null) {
            if (pendingWebViewCacheClear) {
                pendingWebViewCacheClear = false;
                webView.clearCache(true);
            }
            webView.setBackgroundColor(Color.BLACK);
            WebSettings settings = webView.getSettings();
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setSupportMultipleWindows(false);
            settings.setJavaScriptCanOpenWindowsAutomatically(false);
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setCacheMode(WebSettings.LOAD_DEFAULT);
            settings.setUseWideViewPort(true);
            settings.setLoadWithOverviewMode(true);
            settings.setSupportZoom(false);
            settings.setBuiltInZoomControls(false);
            settings.setDisplayZoomControls(false);
            settings.setTextZoom(100);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
                CookieManager.getInstance().setAcceptCookie(true);
                CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);
            }
            String origUa = settings.getUserAgentString();
            if (origUa != null && origUa.contains("; wv)")) {
                settings.setUserAgentString(origUa.replace("; wv)", ")"));
            } else if (origUa == null || origUa.isEmpty()) {
                settings.setUserAgentString(MOBILE_CHROME_UA);
            }

            webView.addJavascriptInterface(new OpenFrameNativeBridge(), "OpenFrameNative");

            // Preserve Capacitor WebRTC permissions while supporting true edge-to-edge native fullscreen video
            webView.setWebChromeClient(new BridgeWebChromeClient(capBridge) {
                @Override
                public void onShowCustomView(View view, CustomViewCallback callback) {
                    if (customFullscreenView != null) {
                        callback.onCustomViewHidden();
                        return;
                    }
                    customFullscreenView = view;
                    customViewCallback = callback;
                    view.setBackgroundColor(Color.BLACK);
                    FrameLayout decor = (FrameLayout) getWindow().getDecorView();
                    decor.addView(
                        view,
                        new FrameLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.MATCH_PARENT
                        )
                    );
                    applyCinemaWindowChrome(true);
                }

                @Override
                public void onHideCustomView() {
                    hideNativeCustomFullscreen();
                }

                @Override
                public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, android.os.Message resultMsg) {
                    // Block all popup tabs / window.open redirects to Chrome from embedded players
                    return false;
                }
            });

            // Enable direct MP4/video saving to Android Phone Downloads folder
            webView.setDownloadListener(new DownloadListener() {
                @Override
                public void onDownloadStart(
                    String url,
                    String userAgent,
                    String contentDisposition,
                    String mimetype,
                    long contentLength
                ) {
                    if (url == null) return;
                    Uri parsed = Uri.parse(url);
                    String scheme = parsed.getScheme() != null ? parsed.getScheme().toLowerCase(Locale.ROOT) : "";
                    if (!"https".equals(scheme) && !"http".equals(scheme)) return;

                    try {
                        DownloadManager.Request request = new DownloadManager.Request(parsed);
                        request.setMimeType(mimetype != null && !mimetype.isEmpty() ? mimetype : "video/mp4");
                        String cookies = CookieManager.getInstance().getCookie(url);
                        if (cookies != null) request.addRequestHeader("cookie", cookies);
                        request.addRequestHeader("User-Agent", userAgent);
                        String fileName = URLUtil.guessFileName(url, contentDisposition, mimetype);
                        if (!fileName.toLowerCase(Locale.ROOT).endsWith(".mp4") &&
                            !fileName.toLowerCase(Locale.ROOT).endsWith(".webm")) {
                            fileName = fileName + ".mp4";
                        }
                        request.setTitle(fileName);
                        request.setDescription("Saving CinePulse video to Mobile Downloads");
                        request.allowScanningByMediaScanner();
                        request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                        request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, "CinePulse/" + fileName);

                        DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
                        if (dm != null) {
                            dm.enqueue(request);
                            Toast.makeText(
                                MainActivity.this,
                                "Downloading to Downloads/CinePulse/" + fileName,
                                Toast.LENGTH_LONG
                            ).show();
                        }
                    } catch (Exception ignored) {
                        Toast.makeText(
                            MainActivity.this,
                            "Unable to start download on this device.",
                            Toast.LENGTH_SHORT
                        ).show();
                    }
                }
            });
        }

        capBridge.setWebViewClient(new BridgeWebViewClient(capBridge) {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request != null ? request.getUrl() : null;
                if (isBlockedAdUrl(url) && !isAllowedOwnVastUrl(url)) {
                    return emptyBlockedResponse(url);
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request != null ? request.getUrl() : null;
                if (url != null) {
                    String scheme = url.getScheme() != null ? url.getScheme().toLowerCase(Locale.ROOT) : "";
                    if ("intent".equals(scheme) || "market".equals(scheme) || "tg".equals(scheme)
                            || "whatsapp".equals(scheme) || "tel".equals(scheme) || "mailto".equals(scheme)
                            || "javascript".equals(scheme) || isBlockedAdUrl(url)) {
                        return true;
                    }
                    String host = url.getHost() != null ? url.getHost().toLowerCase(Locale.ROOT) : "";
                    String path = url.getPath() != null ? url.getPath().toLowerCase(Locale.ROOT) : "";
                    if ((host.endsWith("youtube.com") || host.equals("youtu.be")) && !path.startsWith("/embed/")) {
                        return true;
                    }
                    if (host.endsWith("dailymotion.com") && !path.startsWith("/embed/") && !path.startsWith("/player")) {
                        return true;
                    }
                    // Never allow video/iframe taps to hijack the main WebView or launch external Chrome
                    if (request.isForMainFrame() && ("http".equals(scheme) || "https".equals(scheme))) {
                        String currentUrl = view != null ? view.getUrl() : null;
                        String currentHost = "";
                        if (currentUrl != null) {
                            try {
                                String h = Uri.parse(currentUrl).getHost();
                                if (h != null) currentHost = h.toLowerCase(Locale.ROOT);
                            } catch (Exception ignored) {}
                        }
                        boolean isSameAppHost = host.isEmpty()
                            || host.equals("localhost")
                            || host.equals("127.0.0.1")
                            || host.endsWith(".run.app")
                            || (!currentHost.isEmpty() && host.equals(currentHost));
                        if (!isSameAppHost) {
                            return true;
                        }
                    }
                }
                return super.shouldOverrideUrlLoading(view, request);
            }
        });

        // YouTube / Netflix / Hotstar-style step-by-step Back Navigation
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (customFullscreenView != null) {
                    hideNativeCustomFullscreen();
                    return;
                }
                if (ytLoginMode || ytBrowserMode) {
                    if (ytWebView != null && ytWebView.canGoBack()) {
                        ytWebView.goBack();
                        return;
                    }
                    closeYoutubeOverlayInternal();
                    return;
                }
                if (webView != null) {
                    webView.evaluateJavascript(
                        "(function(){ try { return window.__openframeHandleBack ? Boolean(window.__openframeHandleBack()) : false; } catch(e) { return false; } })()",
                        new ValueCallback<String>() {
                            @Override
                            public void onReceiveValue(String value) {
                                boolean handledInApp = "true".equalsIgnoreCase(value != null ? value.trim() : "");
                                if (handledInApp) {
                                    return;
                                }
                                if (ytActive) {
                                    closeYoutubeOverlayInternal();
                                    return;
                                }
                                long now = System.currentTimeMillis();
                                if (now - lastRootBackPressMs <= 2000L) {
                                    finish();
                                } else {
                                    lastRootBackPressMs = now;
                                    Toast.makeText(
                                        MainActivity.this,
                                        "Press back again to exit CinePulse",
                                        Toast.LENGTH_SHORT
                                    ).show();
                                }
                            }
                        }
                    );
                } else {
                    finish();
                }
            }
        });
    }

    private boolean isSystemPipSupportedInternal() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            && getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE);
    }

    private PictureInPictureParams buildPipParams() {
        PictureInPictureParams.Builder builder = new PictureInPictureParams.Builder()
            .setAspectRatio(new Rational(16, 9));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            boolean shouldAuto = (activePlaybackForPip || ytActive) && !ytLoginMode && !otaDownloading;
            builder.setAutoEnterEnabled(shouldAuto);
            builder.setSeamlessResizeEnabled(true);
        }
        return builder.build();
    }

    private void updateAutoPipParams() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && isSystemPipSupportedInternal()) {
            try {
                setPictureInPictureParams(buildPipParams());
            } catch (Exception ignored) {}
        }
    }

    private void applyYoutubePipLayout(boolean enteringPip) {
        if (!ytActive || ytOverlayContainer == null) return;
        if (enteringPip) {
            FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) ytOverlayContainer.getLayoutParams();
            lp.leftMargin = 0;
            lp.topMargin = 0;
            lp.width = ViewGroup.LayoutParams.MATCH_PARENT;
            lp.height = ViewGroup.LayoutParams.MATCH_PARENT;
            ytOverlayContainer.setLayoutParams(lp);
            ytOverlayContainer.setVisibility(View.VISIBLE);
            ytOverlayContainer.bringToFront();
            if (ytFloatingBackBtn != null) {
                ytFloatingBackBtn.setVisibility(View.GONE);
            }
            if (ytWebView != null) {
                ytWebView.onResume();
                ytWebView.resumeTimers();
                ytWebView.evaluateJavascript(buildYoutubeTheaterScript(), null);
            }
        }
    }

    private void enterSystemPipInternal() {
        if (!isSystemPipSupportedInternal()) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (isInPictureInPictureMode()) return;
            try {
                setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                Bridge capBridge = getBridge();
                WebView mainWv = capBridge != null ? capBridge.getWebView() : null;
                if (mainWv != null) {
                    mainWv.evaluateJavascript(
                        "(function(){ try { if (window.__openframeOnSystemPipChanged) { window.__openframeOnSystemPipChanged(true); } } catch(e){} })()",
                        null
                    );
                }
                applyYoutubePipLayout(true);
                enterPictureInPictureMode(buildPipParams());
            } catch (Exception ignored) {}
        }
    }

    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            && Build.VERSION.SDK_INT < Build.VERSION_CODES.S
            && (activePlaybackForPip || ytActive)
            && !ytLoginMode
            && !otaDownloading
            && isSystemPipSupportedInternal()) {
            enterSystemPipInternal();
        }
    }

    @Override
    public void onPictureInPictureModeChanged(boolean isInPictureInPictureMode, Configuration newConfig) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig);
        Bridge capBridge = getBridge();
        WebView mainWv = capBridge != null ? capBridge.getWebView() : null;
        if (isInPictureInPictureMode) {
            applyYoutubePipLayout(true);
            if (mainWv != null) {
                mainWv.onResume();
                mainWv.resumeTimers();
                mainWv.evaluateJavascript(
                    "(function(){ try { if (window.__openframeOnSystemPipChanged) { window.__openframeOnSystemPipChanged(true); } var v=document.querySelector('video'); if(v&&v.paused){v.play().catch(function(){});} } catch(e){} })()",
                    null
                );
            }
        } else {
            if (mainWv != null) {
                mainWv.evaluateJavascript(
                    "(function(){ try { if (window.__openframeOnSystemPipChanged) { window.__openframeOnSystemPipChanged(false); } } catch(e){} })()",
                    null
                );
            }
        }
    }

    @Override
    public void onPause() {
        boolean inPip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode();
        if (!inPip && ytWebView != null && ytActive) {
            ytWebView.onPause();
        }
        super.onPause();
        if (inPip) {
            Bridge capBridge = getBridge();
            WebView mainWv = capBridge != null ? capBridge.getWebView() : null;
            if (mainWv != null) {
                mainWv.onResume();
                mainWv.resumeTimers();
            }
            if (ytWebView != null && ytActive) {
                ytWebView.onResume();
                ytWebView.resumeTimers();
            }
        }
    }

    @Override
    public void onStart() {
        super.onStart();
        if (appWentToBackground) {
            appWentToBackground = false;
            // No App Open ad when returning to the app; ads trigger only on movie click.
        }
    }

    @Override
    public void onStop() {
        boolean inPip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode();
        if (!inPip && !isAnyFullscreenAdShowing && !isChangingConfigurations()) {
            appWentToBackground = true;
        }
        super.onStop();
    }

    @Override
    public void onResume() {
        super.onResume();
        if (ytWebView != null && ytActive) {
            ytWebView.onResume();
        }
        if (admobSdkInitialized) {
            if (admobInterstitialAd == null && !admobLoading) {
                admobRetryCount = 0;
                loadAdmobInterstitialInternal();
            }
            if (admobRewardedAd == null && !admobRewardedLoading) {
                admobRewardedRetryCount = 0;
                loadAdmobRewardedInternal();
            }
        }
    }

    private void captureIncomingDeepLink(Intent intent, boolean dispatchImmediately) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return;
        Uri data = intent.getData();
        if (data == null) return;
        String scheme = data.getScheme() != null ? data.getScheme().toLowerCase() : "";
        if (!"https".equals(scheme) && !"http".equals(scheme) && !"cinepulse".equals(scheme)) return;
        String urlStr = data.toString();
        long now = System.currentTimeMillis();
        if (urlStr.equals(lastHandledDeepLink) && (now - lastHandledDeepLinkMs) < 2500L) {
            return;
        }
        lastHandledDeepLink = urlStr;
        lastHandledDeepLinkMs = now;
        pendingDeepLink = urlStr;
        if (dispatchImmediately) {
            mainHandler.post(() -> {
                Bridge capBridge = getBridge();
                if (capBridge == null || capBridge.getWebView() == null) return;
                String escaped = JSONObject.quote(urlStr);
                capBridge.getWebView().evaluateJavascript(
                    "if (typeof window.__openframeDeepLink === 'function') { window.__openframeDeepLink(" + escaped + "); }",
                    null
                );
            });
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        captureIncomingDeepLink(intent, true);
    }

    @Override
    public void onDestroy() {
        mainHandler.removeCallbacksAndMessages(null);
        hideInlineBannerAdInternal();
        closeYoutubeOverlayInternal();
        stopLocalStreamServer();
        if (otaExecutor != null) otaExecutor.shutdownNow();
        super.onDestroy();
    }
}
