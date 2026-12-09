package com.kaimaila.app;

import android.os.Bundle;
import android.net.Uri;
import android.text.InputType;
import android.view.View;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.TextView;

import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;

import org.json.JSONObject;

/**
 * 账号登录入口。
 *
 * 手机号通过服务端一次性验证码状态机登录；验证码发送、冷却、核验和会话签发都在服务端。
 * 微信/QQ 仍需真实供应商的服务端授权适配器，客户端不接受 openid/unionid，也不伪造成功态。
 */
public final class LoginActivity extends AppCompatActivity implements Net.Listener {
    private static final String PROVIDER_PHONE = "phone";
    private static final String PROVIDER_WECHAT = "wechat";
    private static final String PROVIDER_QQ = "qq";

    private EditText loginId;
    private EditText otpCode;
    private EditText password;
    private EditText displayName;
    private TextView status;
    private TextView bindingHint;
    private TextView formTitle;
    private TextView formHint;
    private TextView providerTitle;
    private TextView providerBody;
    private View phonePanel;
    private View providerPanel;
    private TextView loginWechat;
    private TextView loginQq;
    private TextView loginPhone;
    private TextView sendOtp;
    private TextView passwordMode;
    private TextView logoutButton;
    private TextView deleteButton;

    private String selectedProvider = PROVIDER_PHONE;
    private String pendingProvider = PROVIDER_PHONE;
    private boolean submitting;
    private boolean loggingOut;
    private boolean deletionSubmitting;
    private boolean deletionPending;
    private String deletionRequestId = "";
    private String phoneDeliveryId = "";
    private boolean passwordModeEnabled;
    private String pendingOAuthState = "";
    private WebView oauthWebView;
    private AlertDialog oauthDialog;

    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_login);
        EdgeToEdgeHelper.apply(this);

        loginId = findViewById(R.id.accountLoginId);
        otpCode = findViewById(R.id.accountOtp);
        password = findViewById(R.id.accountPassword);
        displayName = findViewById(R.id.accountDisplayName);
        status = findViewById(R.id.accountStatus);
        bindingHint = findViewById(R.id.accountBindingHint);
        formTitle = findViewById(R.id.accountFormTitle);
        formHint = findViewById(R.id.accountFormHint);
        providerTitle = findViewById(R.id.accountProviderTitle);
        providerBody = findViewById(R.id.accountProviderBody);
        phonePanel = findViewById(R.id.accountPhonePanel);
        providerPanel = findViewById(R.id.accountProviderPanel);
        loginWechat = findViewById(R.id.loginWechat);
        loginQq = findViewById(R.id.loginQQ);
        loginPhone = findViewById(R.id.loginPhone);
        sendOtp = findViewById(R.id.accountSendOtp);
        passwordMode = findViewById(R.id.accountPasswordMode);
        logoutButton = findViewById(R.id.accountLogout);
        deleteButton = findViewById(R.id.accountDeleteRequest);

        findViewById(R.id.accountBack).setOnClickListener(v -> finish());
        findViewById(R.id.accountLogin).setOnClickListener(v -> submit(false));
        findViewById(R.id.accountRegister).setOnClickListener(v -> submit(true));
        loginWechat.setOnClickListener(v -> selectProvider(PROVIDER_WECHAT));
        loginQq.setOnClickListener(v -> selectProvider(PROVIDER_QQ));
        loginPhone.setOnClickListener(v -> selectProvider(PROVIDER_PHONE));
        sendOtp.setOnClickListener(v -> requestPhoneCode());
        passwordMode.setOnClickListener(v -> setPasswordMode(!passwordModeEnabled));
        findViewById(R.id.accountProviderAuthorize)
                .setOnClickListener(v -> requestProviderAuthorization());
        logoutButton.setOnClickListener(v -> logoutAccount());
        deleteButton.setOnClickListener(v -> {
            if (deletionPending) cancelAccountDeletion(); else requestAccountDeletion();
        });

        selectProvider(PROVIDER_PHONE);
        refreshSessionState();
    }

    @Override protected void onResume() {
        super.onResume();
        Net.get().addListener(this);
        refreshSessionState();
        if (!Net.get().isOpen()) status.setText("正在连接本机服务器…");
        else if (!submitting) status.setText("已连接服务端 · 可以安全登录");
    }

    @Override protected void onDestroy() {
        closeOAuthBrowser();
        super.onDestroy();
    }

    @Override protected void onPause() {
        Net.get().removeListener(this);
        super.onPause();
    }

    private void selectProvider(String provider) {
        selectedProvider = provider;
        boolean phone = PROVIDER_PHONE.equals(provider);
        phonePanel.setVisibility(phone ? View.VISIBLE : View.GONE);
        providerPanel.setVisibility(phone ? View.GONE : View.VISIBLE);
        setProviderVisual(loginWechat, PROVIDER_WECHAT.equals(provider));
        setProviderVisual(loginQq, PROVIDER_QQ.equals(provider));
        setProviderVisual(loginPhone, phone);

        if (phone) {
            setPasswordMode(false);
            formTitle.setText("手机号登录");
            formHint.setText("验证码由服务端发送，核验成功后才建立登录会话。");
            loginId.setHint("手机号");
            loginId.setInputType(InputType.TYPE_CLASS_PHONE);
            if (!submitting) status.setText("手机号登录由本机服务端核验，不在客户端判定成功");
            return;
        }

        String label = providerLabel(provider);
        providerTitle.setText(label + "授权登录");
        providerBody.setText(label + "登录必须由服务端完成授权码校验、账号绑定和会话签发。"
                + "当前 APK 未内置第三方 SDK，不会在手机端伪造登录成功。"
                + "点击下方按钮只会提交授权申请。");
        if (!submitting) status.setText(label + "授权尚未配置，请先由服务端完成 OAuth 接入");
    }

    private void setProviderVisual(TextView view, boolean active) {
        view.setBackgroundResource(active
                ? R.drawable.bg_login_provider_active : R.drawable.bg_login_provider);
        view.setTextColor(getColor(active ? R.color.green : R.color.txt2));
    }

    private void requestProviderAuthorization() {
        if (PROVIDER_PHONE.equals(selectedProvider)) return;
        String label = providerLabel(selectedProvider);
        if (!Net.get().isOpen()) {
            status.setText("服务器未连接，暂时不能提交" + label + "授权申请");
            return;
        }
        try {
            JSONObject request = new JSONObject();
            // 这是第三方供应商授权边界；客户端只提交申请，不生成 token、不落登录态。
            request.put("t", "account_provider_begin");
            request.put("provider", selectedProvider);
            request.put("client", "android");
            request.put("purpose", "login");
            request.put("callback", "server_authorization");
            if (!Net.get().send(request)) {
                status.setText("授权申请发送失败，请检查服务器连接");
                return;
            }
            pendingProvider = selectedProvider;
            status.setText(label + "授权申请已提交，等待服务端回调；当前不会自动登录");
            providerBody.setText(label + "授权申请已发往服务端。只有收到服务端签发的 accountToken，"
                    + "并完成本机安全保存后才算登录成功；没有回调就保持未登录。");
        } catch (Exception e) {
            status.setText("授权申请格式错误，未建立登录态");
        }
    }

    private void openOAuthBrowser(String url, String provider, String state) {
        if (url == null || url.trim().isEmpty() || state == null || state.trim().isEmpty()) {
            status.setText("服务端没有返回有效授权地址，登录未开始");
            return;
        }
        pendingProvider = provider;
        pendingOAuthState = state;
        oauthWebView = new WebView(this);
        oauthWebView.getSettings().setJavaScriptEnabled(true);
        oauthWebView.getSettings().setDomStorageEnabled(true);
        oauthWebView.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return interceptOAuthCallback(request == null ? null : request.getUrl());
            }

            @Override public boolean shouldOverrideUrlLoading(WebView view, String target) {
                return interceptOAuthCallback(Uri.parse(target));
            }
        });
        oauthDialog = new AlertDialog.Builder(this)
                .setTitle(providerLabel(provider) + "授权")
                .setView(oauthWebView)
                .setNegativeButton("取消", (dialog, which) -> closeOAuthBrowser())
                .create();
        oauthDialog.setOnDismissListener(dialog -> {
            if (oauthWebView != null) oauthWebView.stopLoading();
        });
        oauthDialog.show();
        oauthWebView.loadUrl(url);
        status.setText(providerLabel(provider) + "授权页面已打开，授权结果只交给服务端核验");
    }

    private boolean interceptOAuthCallback(Uri uri) {
        if (uri == null || !"kaimaila".equalsIgnoreCase(uri.getScheme())
                || !"oauth".equalsIgnoreCase(uri.getHost()) || !"/callback".equals(uri.getPath())) {
            return false;
        }
        String state = uri.getQueryParameter("state");
        String code = uri.getQueryParameter("code");
        String providerError = uri.getQueryParameter("error");
        closeOAuthBrowser();
        if (!pendingOAuthState.equals(state)) {
            pendingOAuthState = "";
            status.setText("授权状态不匹配，已拒绝本次登录");
            return true;
        }
        if (code == null || code.trim().isEmpty() || providerError != null) {
            pendingOAuthState = "";
            status.setText("授权未完成，请重试");
            return true;
        }
        submitOAuthCode(code, state);
        return true;
    }

    private void submitOAuthCode(String code, String state) {
        if (!Net.get().isOpen()) {
            pendingOAuthState = "";
            status.setText("服务器已断开，授权结果未提交");
            return;
        }
        try {
            JSONObject request = new JSONObject();
            request.put("t", "account_provider_complete");
            request.put("provider", pendingProvider);
            request.put("state", state);
            request.put("code", code);
            String name = displayName.getText().toString().trim();
            if (!name.isEmpty()) request.put("name", name);
            submitting = true;
            setFormEnabled(false);
            status.setText("正在由服务端核验授权并签发会话…");
            if (!Net.get().send(request)) {
                submitting = false;
                setFormEnabled(true);
                status.setText("授权结果未发送，登录未完成");
            }
        } catch (Exception e) {
            submitting = false;
            setFormEnabled(true);
            status.setText("授权结果格式错误，登录未完成");
        } finally {
            pendingOAuthState = "";
        }
    }

    private void closeOAuthBrowser() {
        if (oauthDialog != null && oauthDialog.isShowing()) oauthDialog.dismiss();
        if (oauthWebView != null) {
            oauthWebView.stopLoading();
            oauthWebView.destroy();
            oauthWebView = null;
        }
        oauthDialog = null;
    }

    private void submit(boolean register) {
        if (!PROVIDER_PHONE.equals(selectedProvider)) {
            requestProviderAuthorization();
            return;
        }
        if (!passwordModeEnabled) {
            submitPhoneOtp();
            return;
        }
        if (submitting) return;
        String id = loginId.getText().toString().trim();
        String pwd = password.getText().toString();
        String name = displayName.getText().toString().trim();
        if (id.length() < 6 || pwd.length() < 8) {
            status.setText("手机号/账号至少 6 位，密码至少 8 位");
            return;
        }
        if (register && name.isEmpty()) name = "开麦用户";
        try {
            JSONObject request = new JSONObject();
            request.put("t", register ? "account_register" : "account_login");
            request.put("loginId", id);
            request.put("password", pwd);
            request.put("provider", PROVIDER_PHONE);
            if (!name.isEmpty()) request.put("name", name);
            pendingProvider = PROVIDER_PHONE;
            submitting = true;
            setFormEnabled(false);
            if (!Net.get().send(request)) {
                submitting = false;
                setFormEnabled(true);
                status.setText("服务器未连接，请稍后重试");
            } else {
                status.setText(register ? "正在由服务端创建账号…" : "正在由服务端核验登录…");
            }
        } catch (Exception e) {
            submitting = false;
            setFormEnabled(true);
            status.setText("请求格式错误，未建立登录态");
        }
    }

    private void setFormEnabled(boolean enabled) {
        findViewById(R.id.accountLogin).setEnabled(enabled);
        findViewById(R.id.accountRegister).setEnabled(enabled);
        loginId.setEnabled(enabled);
        password.setEnabled(enabled);
        displayName.setEnabled(enabled);
        if (otpCode != null) otpCode.setEnabled(enabled);
        if (sendOtp != null) sendOtp.setEnabled(enabled && !passwordModeEnabled);
    }

    private void setPasswordMode(boolean enabled) {
        passwordModeEnabled = enabled;
        boolean phone = PROVIDER_PHONE.equals(selectedProvider);
        View otpRow = findViewById(R.id.accountOtpRow);
        if (otpRow != null) otpRow.setVisibility(phone && !enabled ? View.VISIBLE : View.GONE);
        password.setVisibility(phone && enabled ? View.VISIBLE : View.GONE);
        findViewById(R.id.accountRegister).setVisibility(phone && enabled ? View.VISIBLE : View.GONE);
        passwordMode.setText(enabled ? "使用短信验证码登录 ›" : "使用账号密码登录 ›");
        findViewById(R.id.accountLogin).setEnabled(true);
        ((TextView) findViewById(R.id.accountLogin)).setText(enabled ? "登录" : "手机号登录 / 注册");
        if (phone) formHint.setText(enabled ? "兼容旧账号密码；密码只在服务端校验。"
                : "验证码由服务端发送，核验成功后才建立登录会话。");
    }

    private void requestPhoneCode() {
        if (passwordModeEnabled || submitting || !Net.get().isOpen()) {
            status.setText("服务器未连接，暂不能发送验证码");
            return;
        }
        String phone = loginId.getText().toString().trim();
        if (phone.length() < 7) {
            status.setText("请输入有效手机号");
            return;
        }
        try {
            JSONObject request = new JSONObject();
            request.put("t", "account_phone_code");
            request.put("phone", phone);
            request.put("purpose", "login");
            sendOtp.setEnabled(false);
            status.setText("正在由服务端发送验证码…");
            if (!Net.get().send(request)) {
                sendOtp.setEnabled(true);
                status.setText("验证码未发送，请检查服务器连接");
                return;
            }
            sendOtp.setText("60 秒后重试");
            sendOtp.postDelayed(() -> {
                if (!isFinishing() && !passwordModeEnabled) {
                    sendOtp.setEnabled(true);
                    sendOtp.setText("获取验证码");
                }
            }, 60_000L);
        } catch (Exception e) {
            sendOtp.setEnabled(true);
            status.setText("请求格式错误，未发送验证码");
        }
    }

    private void submitPhoneOtp() {
        if (submitting) return;
        String phone = loginId.getText().toString().trim();
        String code = otpCode.getText().toString().trim();
        String name = displayName.getText().toString().trim();
        if (phone.length() < 7 || !code.matches("\\d{6}")) {
            status.setText("请输入手机号和 6 位验证码");
            return;
        }
        if (phoneDeliveryId.isEmpty()) {
            status.setText("请先获取验证码");
            return;
        }
        try {
            JSONObject request = new JSONObject();
            request.put("t", "account_phone_login");
            request.put("phone", phone);
            request.put("deliveryId", phoneDeliveryId);
            request.put("code", code);
            if (!name.isEmpty()) request.put("name", name);
            pendingProvider = PROVIDER_PHONE;
            submitting = true;
            setFormEnabled(false);
            if (!Net.get().send(request)) {
                submitting = false;
                setFormEnabled(true);
                status.setText("服务器未连接，登录未完成");
            } else status.setText("正在由服务端核验验证码…");
        } catch (Exception e) {
            submitting = false;
            setFormEnabled(true);
            status.setText("请求格式错误，未建立登录态");
        }
    }

    private void refreshSessionState() {
        String token = SecurePrefs.getAccountToken(this);
        if (token.isEmpty()) {
            bindingHint.setText("未登录 · 登录凭证只保存在本机安全区");
            logoutButton.setVisibility(View.GONE);
            deleteButton.setVisibility(View.GONE);
            deletionPending = false;
            deletionRequestId = "";
            return;
        }
        logoutButton.setVisibility(View.VISIBLE);
        deleteButton.setVisibility(View.VISIBLE);
        deleteButton.setEnabled(!deletionSubmitting);
        deleteButton.setText(deletionPending ? "撤回注销申请" : "申请注销账号");
        if (Net.get().isOpen()) queryAccountDeletion();
        String provider = SecurePrefs.getAuthProvider(this);
        String source = providerLabel(provider.isEmpty() ? PROVIDER_PHONE : provider);
        long expiresAt = SecurePrefs.getAuthExpiresAt(this);
        if (expiresAt > 0 && expiresAt <= System.currentTimeMillis()) {
            bindingHint.setText("本机有已过期的加密会话 · 仍需服务端重新确认");
        } else {
            bindingHint.setText("本机已有" + source + "加密会话 · 仍需服务端确认有效");
        }
    }

    /**
     * 注销先由服务端撤销会话，收到确认后才清理本机凭证并生成新的匿名身份。
     * 断网时不做“假注销”，避免用户以为原账号已经从服务端下线。
     */
    private void logoutAccount() {
        if (loggingOut) return;
        String token = SecurePrefs.getAccountToken(this);
        if (token.isEmpty()) { refreshSessionState(); return; }
        if (!Net.get().isOpen()) {
            status.setText("服务器未连接，暂不能安全退出账号");
            return;
        }
        try {
            JSONObject request = new JSONObject();
            request.put("t", "account_logout");
            request.put("accountToken", token);
            if (!Net.get().send(request)) {
                status.setText("注销请求未发送，账号仍保持登录");
                return;
            }
            loggingOut = true;
            logoutButton.setEnabled(false);
            status.setText("正在由服务端注销当前账号…");
        } catch (Exception e) {
            status.setText("注销请求失败，账号仍保持登录");
        }
    }

    private void queryAccountDeletion() {
        String token = SecurePrefs.getAccountToken(this);
        if (token.isEmpty() || !Net.get().isOpen()) return;
        try {
            JSONObject request = new JSONObject();
            request.put("t", "account_delete_status");
            request.put("accountToken", token);
            Net.get().send(request);
        } catch (Exception ignored) { }
    }

    private void requestAccountDeletion() {
        String token = SecurePrefs.getAccountToken(this);
        if (token.isEmpty()) { status.setText("请先登录账号"); return; }
        new AlertDialog.Builder(this)
                .setTitle("申请注销账号")
                .setMessage("申请提交后进入 7 天冷静期，期间可以撤回。执行后会清除个人资料和登录绑定；钱包、订单、风控与审计流水会按合规要求保留并脱敏。确定继续吗？")
                .setNegativeButton("暂不注销", null)
                .setPositiveButton("提交申请", (dialog, which) -> sendAccountDeletionRequest())
                .show();
    }

    private void sendAccountDeletionRequest() {
        if (deletionSubmitting || !Net.get().isOpen()) {
            status.setText("服务器未连接，暂不能提交注销申请");
            return;
        }
        try {
            JSONObject request = new JSONObject();
            request.put("t", "account_delete_request");
            request.put("accountToken", SecurePrefs.getAccountToken(this));
            deletionSubmitting = true;
            deleteButton.setEnabled(false);
            status.setText("正在由服务端创建注销申请…");
            if (!Net.get().send(request)) {
                deletionSubmitting = false;
                deleteButton.setEnabled(true);
                status.setText("注销申请未发送，账号仍保持有效");
            }
        } catch (Exception e) {
            deletionSubmitting = false;
            deleteButton.setEnabled(true);
            status.setText("注销申请失败，账号仍保持有效");
        }
    }

    private void cancelAccountDeletion() {
        if (deletionSubmitting || deletionRequestId.isEmpty() || !Net.get().isOpen()) {
            status.setText("服务器未连接，暂不能撤回注销申请");
            return;
        }
        new AlertDialog.Builder(this)
                .setTitle("撤回注销申请")
                .setMessage("撤回后账号继续正常使用，确定撤回吗？")
                .setNegativeButton("保留申请", null)
                .setPositiveButton("撤回", (dialog, which) -> {
                    try {
                        JSONObject request = new JSONObject();
                        request.put("t", "account_delete_cancel");
                        request.put("accountToken", SecurePrefs.getAccountToken(this));
                        request.put("requestId", deletionRequestId);
                        deletionSubmitting = true;
                        deleteButton.setEnabled(false);
                        Net.get().send(request);
                    } catch (Exception ignored) {
                        deletionSubmitting = false;
                        deleteButton.setEnabled(true);
                    }
                }).show();
    }

    @Override public void onMessage(JSONObject message) {
        runOnUiThread(() -> handleMessage(message));
    }

    private void handleMessage(JSONObject message) {
        String type = message.optString("t", "");
        if ("account_provider_pending".equals(type)) {
            runOnUiThread(() -> status.setText("授权已进入服务端队列，等待第三方回调"));
            return;
        }
        if ("account_provider_challenge".equals(type)) {
            openOAuthBrowser(message.optString("authorizationUrl", ""),
                    message.optString("provider", pendingProvider),
                    message.optString("state", ""));
            return;
        }
        if ("account_provider_error".equals(type)) {
            runOnUiThread(() -> status.setText(message.optString("msg", "第三方授权未完成")));
            return;
        }
        if ("phone_code_sent".equals(type)) {
            phoneDeliveryId = message.optString("deliveryId", "");
            status.setText(phoneDeliveryId.isEmpty() ? "验证码发送失败，请重试" : "验证码已发送 · 5 分钟内有效");
            return;
        }
        if ("account_error".equals(type)) {
            submitting = false;
            loggingOut = false;
            setFormEnabled(true);
            logoutButton.setEnabled(true);
            deleteButton.setEnabled(true);
            if (sendOtp != null && !passwordModeEnabled) sendOtp.setEnabled(true);
            deletionSubmitting = false;
            String msg = message.optString("msg", "登录失败");
            if ("session_expired".equals(message.optString("code", ""))) {
                SecurePrefs.removeAccountToken(this);
                refreshSessionState();
            }
            runOnUiThread(() -> status.setText(msg));
            return;
        }
        if ("account_logout_ok".equals(type)) {
            loggingOut = false;
            logoutButton.setEnabled(true);
            SecurePrefs.removeAccountToken(this);
            Net.get().myAccountToken = "";
            Net.get().myId = null;
            Net.get().myPublicId = "";
            Net.get().myToken = null;
            Net.get().myDeviceToken = null;
            String guestName = "客人" + (int) (Math.random() * 9000 + 1000);
            Net.get().pendingHello = guestName;
            getSharedPreferences("kaimaila", MODE_PRIVATE).edit()
                    .remove("uid").remove("publicId").remove("token")
                    .remove("deviceToken").putString("name", guestName).apply();
            status.setText("已安全退出，正在切换为游客身份…");
            setResult(RESULT_OK);
            Net.get().close();
            status.postDelayed(this::finish, 260L);
            return;
        }
        if ("account_delete_status".equals(type)) {
            JSONObject row = message.optJSONObject("request");
            if (row == null) {
                deletionPending = false;
                deletionRequestId = "";
            } else {
                deletionPending = "PENDING".equals(row.optString("status"))
                        || "APPROVED".equals(row.optString("status"));
                deletionRequestId = row.optString("requestId", "");
                if (deletionPending) status.setText("注销申请处理中 · 冷静期至 "
                        + new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.CHINA)
                        .format(new java.util.Date(row.optLong("coolingUntil", 0L))));
            }
            deletionSubmitting = false;
            deleteButton.setVisibility(View.VISIBLE);
            deleteButton.setEnabled(true);
            deleteButton.setText(deletionPending ? "撤回注销申请" : "申请注销账号");
            return;
        }
        if ("account_delete_request_ok".equals(type)) {
            deletionSubmitting = false;
            deletionPending = true;
            deletionRequestId = message.optString("requestId", "");
            deleteButton.setEnabled(true);
            deleteButton.setText("撤回注销申请");
            status.setText("注销申请已提交 · 7 天冷静期内可撤回");
            return;
        }
        if ("account_delete_cancel_ok".equals(type)) {
            deletionSubmitting = false;
            deletionPending = false;
            deletionRequestId = "";
            deleteButton.setEnabled(true);
            deleteButton.setText("申请注销账号");
            status.setText("注销申请已撤回，账号继续有效");
            return;
        }
        if (!"account_ok".equals(type)) return;

        String token = message.optString("accountToken", "");
        if (token.isEmpty()) {
            submitting = false;
            setFormEnabled(true);
            status.setText("服务端未返回登录凭证，保持未登录");
            return;
        }
        if (!SecurePrefs.putAccountToken(this, token)) {
            submitting = false;
            setFormEnabled(true);
            status.setText("登录凭证无法安全保存，未完成登录");
            return;
        }

        String provider = message.optString("provider", pendingProvider);
        if (provider.isEmpty()) provider = PROVIDER_PHONE;
        String binding = message.optString("bindingState", "account");
        SecurePrefs.putAuthState(this, provider, binding, message.optLong("expiresAt", 0L));
        getSharedPreferences("kaimaila", MODE_PRIVATE).edit()
                .putString("uid", message.optString("uid", ""))
                .putString("publicId", message.optString("publicId", ""))
                .putString("name", message.optString("name", "开麦用户"))
                .apply();
        Net.get().myAccountToken = token;
        Net.get().myId = message.optString("uid", Net.get().myId);
        Net.get().myPublicId = message.optString("publicId", Net.get().myPublicId);
        Net.get().pendingHello = message.optString("name", "开麦用户");

        submitting = false;
        setFormEnabled(true);
        String source = providerLabel(provider);
        bindingHint.setText("服务端已签发会话 · " + source + "登录已建立");
        status.setText("登录成功，正在返回大厅…");
        setResult(RESULT_OK);
        status.postDelayed(this::finish, 260L);
    }

    @Override public void onOpen() {
        runOnUiThread(() -> {
            queryAccountDeletion();
            if (!submitting) status.setText("已连接服务端 · 可以安全登录");
        });
    }

    @Override public void onClosed(String reason) {
        runOnUiThread(() -> {
            if (submitting) {
                submitting = false;
                setFormEnabled(true);
            }
            status.setText("服务器连接已断开，登录不会在本机完成");
        });
    }

    @Override public void onError(String reason) {
        runOnUiThread(() -> {
            if (submitting) {
                submitting = false;
                setFormEnabled(true);
            }
            status.setText("连接失败，请检查本机服务器");
        });
    }

    private static String providerLabel(String provider) {
        if (PROVIDER_WECHAT.equals(provider) || "wechat_openid".equals(provider)) return "微信";
        if (PROVIDER_QQ.equals(provider) || "qq_unionid".equals(provider)) return "QQ";
        return "手机号";
    }
}
