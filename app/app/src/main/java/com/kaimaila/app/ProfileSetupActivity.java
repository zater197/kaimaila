package com.kaimaila.app;

import android.app.DatePickerDialog;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Calendar;

/**
 * 首次资料闸门与后续资料编辑共用页面。
 * 页面只负责采集，昵称/头像冷却、性别扣钻、年龄分层全部由服务端判定。
 */
public final class ProfileSetupActivity extends AppCompatActivity implements Net.Listener {
    private static final int REQ_PICK_AVATAR = 2101;
    private EditText nameInput;
    private RadioGroup genderGroup;
    private TextView avatarPreview, birthButton, ageHint, status, title, subtitle, save;
    private EditText bioInput;
    private LinearLayout tagGroup, styleGroup;
    private View identityMore;
    private TextView moreToggle;
    private String selectedAvatar = "";
    private String birthDate = "";
    private boolean birthDateSet;
    private boolean birthDateSelected;
    private String profileStyle = "aurora";
    private final ArrayList<String> selectedTags = new ArrayList<>();
    private boolean editMode;
    private boolean submitting;

    private static final String[] TAGS = {
            "狼人杀", "语音陪伴", "听歌", "观影", "方块", "街机", "闲聊", "唱歌",
            "夜猫子", "早睡早起", "社恐友好", "新手友好", "喜欢交朋友", "安静陪伴",
            "搞笑", "陪练", "情绪稳定", "慢热", "话痨", "佛系", "上分中", "宝藏歌单"
    };
    private static final String[][] STYLES = {
            {"aurora", "极光"}, {"midnight", "深夜"}, {"sunset", "晚霞"},
            {"ocean", "海风"}, {"rose", "玫瑰"}
    };

    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_profile_setup);
        EdgeToEdgeHelper.apply(this);
        editMode = getIntent().getBooleanExtra("edit", false);
        nameInput = findViewById(R.id.profileName);
        genderGroup = findViewById(R.id.profileGender);
        avatarPreview = findViewById(R.id.profileAvatarPreview);
        birthButton = findViewById(R.id.profileBirthButton);
        ageHint = findViewById(R.id.profileAgeHint);
        status = findViewById(R.id.profileStatus);
        title = findViewById(R.id.profileSetupTitle);
        subtitle = findViewById(R.id.profileSetupSubtitle);
        save = findViewById(R.id.profileSave);
        bioInput = findViewById(R.id.profileBio);
        tagGroup = findViewById(R.id.profileTagGroup);
        styleGroup = findViewById(R.id.profileStyleGroup);
        identityMore = findViewById(R.id.profileIdentityMore);
        moreToggle = findViewById(R.id.profileMoreToggle);

        title.setText(editMode ? "编辑我的资料" : "先认识一下你");
        subtitle.setText(editMode ? "资料修改规则由服务器执行，生日可以随时更改。"
                : "选一个名字，换一张头像，再决定别人如何认识你。");
        save.setText(editMode ? "保存资料" : "完成资料，进入开麦啦");
        fillInitialValues();
        renderTags();
        renderStyles();
        if (identityMore != null && moreToggle != null) {
            identityMore.setVisibility(editMode ? View.VISIBLE : View.GONE);
            moreToggle.setText(editMode ? "⌃ 收起人设编辑" : "＋ 完善我的人设（可跳过）");
            moreToggle.setOnClickListener(v -> {
                boolean open = identityMore.getVisibility() != View.VISIBLE;
                identityMore.setVisibility(open ? View.VISIBLE : View.GONE);
                moreToggle.setText(open ? "⌃ 收起人设编辑" : "＋ 完善我的人设（可跳过）");
            });
        }

        int[] presets = {R.id.profilePreset1, R.id.profilePreset2, R.id.profilePreset3,
                R.id.profilePreset4, R.id.profilePreset5, R.id.profilePreset6};
        for (int id : presets) findViewById(id).setOnClickListener(v -> {
            nameInput.setText(((TextView) v).getText());
            nameInput.setSelection(nameInput.length());
        });
        findViewById(R.id.profilePickAvatar).setOnClickListener(v -> pickAvatar());
        birthButton.setOnClickListener(v -> pickBirthDate());
        genderGroup.setOnCheckedChangeListener((group, checkedId) -> {
            if (checkedId != -1) status.setText("");
        });
        save.setOnClickListener(v -> submit());
        Net.get().addListener(this);
    }

    private void fillInitialValues() {
        nameInput.setText(getIntent().getStringExtra("name"));
        selectedAvatar = getIntent().getStringExtra("avatar");
        if (selectedAvatar == null) selectedAvatar = "";
        applyAvatar();
        String gender = getIntent().getStringExtra("gender");
        if ("male".equals(gender)) genderGroup.check(R.id.profileGenderMale);
        else if ("female".equals(gender)) genderGroup.check(R.id.profileGenderFemale);
        else if ("secret".equals(gender)) genderGroup.check(R.id.profileGenderSecret);
        // 服务端不再把生日明文回传给客户端；编辑其他资料不要求重新填写生日。
        birthDate = "";
        birthDateSet = getIntent().getBooleanExtra("birthDateSet", false);
        birthDateSelected = false;
        if (bioInput != null) bioInput.setText(getIntent().getStringExtra("bio"));
        selectedTags.clear();
        String rawTags = getIntent().getStringExtra("tags");
        if (rawTags != null && !rawTags.isEmpty()) {
            try {
                JSONArray arr = new JSONArray(rawTags);
                for (int i = 0; i < arr.length(); i++) {
                    String tag = arr.optString(i, "");
                    if (!tag.isEmpty() && !selectedTags.contains(tag)) selectedTags.add(tag);
                }
            } catch (Exception ignored) { }
        }
        profileStyle = getIntent().getStringExtra("profileStyle");
        if (profileStyle == null || profileStyle.isEmpty()) profileStyle = "aurora";
        renderBirth();
    }

    private void renderTags() {
        if (tagGroup == null) return;
        tagGroup.removeAllViews();
        for (String tag : TAGS) {
            TextView chip = new TextView(this);
            chip.setText(tag);
            chip.setTextSize(11);
            chip.setGravity(android.view.Gravity.CENTER);
            chip.setPadding(dp(11), dp(6), dp(11), dp(6));
            chip.setContentDescription("个人标签 " + tag);
            boolean selected = selectedTags.contains(tag);
            chip.setBackgroundResource(selected ? R.drawable.bg_gift_chip_on : R.drawable.bg_gift_chip_off);
            chip.setTextColor(selected ? 0xFF07151A : 0xFFD8E0F0);
            chip.setOnClickListener(v -> {
                if (selectedTags.contains(tag)) selectedTags.remove(tag);
                else if (selectedTags.size() < 5) selectedTags.add(tag);
                else { status.setText("最多选择 5 个标签"); return; }
                renderTags();
            });
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, dp(34));
            lp.setMargins(0, 0, dp(7), dp(7));
            tagGroup.addView(chip, lp);
        }
    }

    private void renderStyles() {
        if (styleGroup == null) return;
        styleGroup.removeAllViews();
        for (String[] item : STYLES) {
            TextView chip = new TextView(this);
            chip.setText(item[1]);
            chip.setTextSize(11);
            chip.setGravity(android.view.Gravity.CENTER);
            chip.setPadding(dp(14), dp(6), dp(14), dp(6));
            chip.setContentDescription("个人风格 " + item[1]);
            boolean selected = item[0].equals(profileStyle);
            chip.setBackgroundResource(selected ? R.drawable.bg_gift_chip_on : R.drawable.bg_gift_chip_off);
            chip.setTextColor(selected ? 0xFF07151A : 0xFFD8E0F0);
            chip.setOnClickListener(v -> { profileStyle = item[0]; renderStyles(); });
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, dp(34));
            lp.setMargins(0, 0, dp(8), 0);
            styleGroup.addView(chip, lp);
        }
    }

    private void pickAvatar() {
        Intent it = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        it.addCategory(Intent.CATEGORY_OPENABLE);
        it.setType("image/*");
        startActivityForResult(it, REQ_PICK_AVATAR);
    }

    private void pickBirthDate() {
        Calendar now = Calendar.getInstance();
        Calendar initial = Calendar.getInstance();
        if (!birthDate.isEmpty()) {
            try {
                String[] p = birthDate.split("-");
                initial.set(Integer.parseInt(p[0]), Integer.parseInt(p[1]) - 1, Integer.parseInt(p[2]));
            } catch (Exception ignored) { }
        } else {
            initial.set(now.get(Calendar.YEAR) - 18, now.get(Calendar.MONTH), now.get(Calendar.DAY_OF_MONTH));
        }
        DatePickerDialog dialog = new DatePickerDialog(this, (view, year, month, day) -> {
            birthDate = String.format(java.util.Locale.ROOT, "%04d-%02d-%02d", year, month + 1, day);
            birthDateSelected = true;
            renderBirth();
        }, initial.get(Calendar.YEAR), initial.get(Calendar.MONTH), initial.get(Calendar.DAY_OF_MONTH));
        dialog.getDatePicker().setMinDate(Calendar.getInstance().getTimeInMillis() - 126L * 365 * 24 * 3600 * 1000);
        dialog.getDatePicker().setMaxDate(now.getTimeInMillis());
        dialog.show();
    }

    private void renderBirth() {
        if (birthDate.isEmpty()) {
            birthButton.setText(editMode && birthDateSet ? "生日已设置 · 点击修改" : "请选择出生日期");
            ageHint.setText("生日仅用于年龄分层，不会公开展示。");
            return;
        }
        int age = calculateAge(birthDate);
        birthButton.setText(birthDate);
        // 这里只做输入预览。真实年龄、成年状态和青少年模式必须以服务端返回为准，
        // 尤其是生日当天、跨时区或设备时间不准时，客户端本地计算可能差 1 岁。
        if (age < 0) ageHint.setText("出生日期无效");
        else ageHint.setText("年龄预览：" + age + " 岁 · 保存后以服务端分层为准");
    }

    private int calculateAge(String raw) {
        try {
            String[] p = raw.split("-");
            // 与服务端 age_policy.js 保持同一口径：以中国时区的年月日比较，
            // 不使用 DAY_OF_YEAR（跨闰年会把生日当天误判为少一岁）。
            java.util.TimeZone china = java.util.TimeZone.getTimeZone("Asia/Shanghai");
            Calendar birth = Calendar.getInstance(china);
            birth.clear();
            birth.setLenient(false);
            birth.set(Integer.parseInt(p[0]), Integer.parseInt(p[1]) - 1, Integer.parseInt(p[2]));
            Calendar now = Calendar.getInstance(china);
            int age = now.get(Calendar.YEAR) - birth.get(Calendar.YEAR);
            int nowMonth = now.get(Calendar.MONTH);
            int birthMonth = birth.get(Calendar.MONTH);
            if (nowMonth < birthMonth
                    || (nowMonth == birthMonth
                    && now.get(Calendar.DAY_OF_MONTH) < birth.get(Calendar.DAY_OF_MONTH))) age--;
            if (age < 0) return -1;
            return age;
        } catch (Exception e) { return -1; }
    }

    private void submit() {
        if (submitting) return;
        String name = nameInput.getText().toString().trim();
        if (name.isEmpty()) { status.setText("请先选择或输入昵称"); return; }
        int checked = genderGroup.getCheckedRadioButtonId();
        String gender = checked == R.id.profileGenderMale ? "male"
                : checked == R.id.profileGenderFemale ? "female"
                : checked == R.id.profileGenderSecret ? "secret" : "";
        if (gender.isEmpty()) { status.setText("请选择性别"); return; }
        if ((!editMode && birthDate.isEmpty()) || (!birthDate.isEmpty() && calculateAge(birthDate) < 0)) {
            status.setText("请选择有效的出生日期"); return;
        }
        try {
            JSONObject req = new JSONObject();
            req.put("t", "profile_update");
            req.put("clientOrderId", java.util.UUID.randomUUID().toString());
            req.put("name", name);
            req.put("gender", gender);
            if (birthDateSelected && !birthDate.isEmpty()) req.put("birthDate", birthDate);
            req.put("bio", bioInput == null ? "" : bioInput.getText().toString().trim());
            req.put("tags", new JSONArray(selectedTags));
            req.put("profileStyle", profileStyle);
            req.put("setup", !editMode);
            if (!selectedAvatar.isEmpty()) req.put("avatar", selectedAvatar);
            submitting = true;
            save.setEnabled(false);
            status.setText("正在由服务端保存资料…");
            if (!Net.get().send(req)) {
                submitting = false; save.setEnabled(true); status.setText("服务器未连接，请稍后重试");
            }
        } catch (Exception e) {
            submitting = false; save.setEnabled(true); status.setText("资料格式错误");
        }
    }

    private void applyAvatar() {
        Avatar.apply(avatarPreview, nameInput == null ? "玩家" : nameInput.getText().toString(), selectedAvatar);
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_PICK_AVATAR || resultCode != RESULT_OK || data == null || data.getData() == null) return;
        String encoded = encodeAvatar(data.getData());
        if (encoded == null) { status.setText("图片处理失败，请换一张试试"); return; }
        selectedAvatar = encoded;
        applyAvatar();
        status.setText("头像已选好，保存资料后生效");
    }

    private String encodeAvatar(Uri uri) {
        try (InputStream is = getContentResolver().openInputStream(uri)) {
            Bitmap src = BitmapFactory.decodeStream(is);
            if (src == null) return null;
            int side = Math.min(src.getWidth(), src.getHeight());
            Bitmap cropped = Bitmap.createBitmap(src, (src.getWidth() - side) / 2,
                    (src.getHeight() - side) / 2, side, side);
            Bitmap small = Bitmap.createScaledBitmap(cropped, 128, 128, true);
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            small.compress(Bitmap.CompressFormat.JPEG, 72, bos);
            return "data:image/jpeg;base64," + Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
        } catch (Exception e) { return null; }
    }

    private void saveProfile(JSONObject p) {
        if (p == null) return;
        String name = p.optString("name", nameInput.getText().toString());
        String avatar = p.optString("avatar", selectedAvatar);
        getSharedPreferences("kaimaila", MODE_PRIVATE).edit()
                .putString("name", name)
                .putString("avatar", avatar)
                .putString("gender", p.optString("gender", ""))
                .remove("birthDate")
                .putString("bio", p.optString("bio", ""))
                .putString("tags", p.optJSONArray("tags") == null ? "[]" : p.optJSONArray("tags").toString())
                .putString("profileStyle", p.optString("profileStyle", "aurora"))
                .putBoolean("profileComplete", p.optBoolean("profileComplete", false))
                .putBoolean("isAdult", p.optBoolean("isAdult", false))
                .putBoolean("youthMode", p.optBoolean("youthMode", false))
                .apply();
        Net.get().myAvatar = avatar;
        Net.get().pendingHello = name;
        if (Net.get().myId != null && !avatar.isEmpty()) Avatar.remember(Net.get().myId, avatar);
    }

    @Override public void onMessage(JSONObject message) {
        runOnUiThread(() -> {
            String type = message.optString("t", "");
            if ("profile_error".equals(type) || ("err".equals(type) && submitting)) {
                submitting = false; save.setEnabled(true);
                status.setText(message.optString("msg", "资料保存失败"));
                return;
            }
            if (!"profile_ok".equals(type) || !submitting) return;
            submitting = false; save.setEnabled(true);
            JSONObject p = message.optJSONObject("profile");
            saveProfile(p);
            if (message.optInt("genderCost", 0) > 0) status.setText("性别已修改，扣除 " + message.optInt("genderCost") + " 钻石");
            setResult(RESULT_OK);
            finish();
        });
    }

    @Override public void onOpen() { }
    @Override public void onClosed(String reason) { runOnUiThread(() -> status.setText("服务器连接已断开，资料不会在本机伪造保存")); }
    @Override public void onError(String reason) { runOnUiThread(() -> status.setText("连接失败，请检查本机服务器")); }

    @Override public void onBackPressed() {
        if (!editMode) { status.setText("首次资料未完成，请先选择昵称、性别和生日"); return; }
        super.onBackPressed();
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
