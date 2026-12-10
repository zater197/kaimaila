package com.kaimaila.app;

import android.content.Context;
import android.widget.Button;

import androidx.appcompat.app.AlertDialog;

/** 资料页与私聊共用的服务端举报流程。选择理由不会自动提交。 */
final class UserReportDialog {
    interface Submit {
        boolean send(String reason, String requestId);
    }

    private static final String[] REASONS = {
            "色情低俗", "政治敏感", "骚扰辱骂", "诈骗引流 / 私下交易",
            "冒充或虚假资料", "未成年人风险", "其他"
    };

    private UserReportDialog() { }

    static void show(Context context, String displayName, Submit submit) {
        final int[] selected = {-1};
        AlertDialog dialog = new AlertDialog.Builder(context)
                .setTitle("举报 " + displayName)
                .setSingleChoiceItems(REASONS, -1, (d, which) -> {
                    selected[0] = which;
                    ((AlertDialog) d).getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(true);
                })
                .setNegativeButton("取消", null)
                .setPositiveButton("提交举报", null)
                .create();
        dialog.show();
        Button send = dialog.getButton(AlertDialog.BUTTON_POSITIVE);
        send.setEnabled(false);
        send.setOnClickListener(v -> {
            if (selected[0] < 0) return;
            String requestId = "user_report_" + java.util.UUID.randomUUID().toString().replace("-", "");
            if (submit.send(REASONS[selected[0]], requestId)) dialog.dismiss();
        });
        ThemeApplier.applyDialog(dialog);
    }
}
