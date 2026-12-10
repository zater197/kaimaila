package com.kaimaila.app;

import android.content.Context;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.BaseAdapter;
import android.widget.TextView;

import org.json.JSONObject;

import java.util.List;

/** 房间公屏行：系统提示低对比显示，用户消息保留公开身份与对象入口。 */
public final class RoomChatAdapter extends BaseAdapter {
    public interface UserClickListener {
        void onUserClick(String publicId, String name, String avatar);
    }

    private static final int TYPE_USER = 0;
    private static final int TYPE_SYSTEM = 1;

    private final LayoutInflater inflater;
    private final List<JSONObject> rows;
    private final UserClickListener userClickListener;

    public RoomChatAdapter(Context context, List<JSONObject> rows, UserClickListener listener) {
        this.inflater = LayoutInflater.from(context);
        this.rows = rows;
        this.userClickListener = listener;
    }

    @Override public int getCount() { return rows.size(); }
    @Override public JSONObject getItem(int position) { return rows.get(position); }
    @Override public long getItemId(int position) { return position; }
    @Override public int getViewTypeCount() { return 2; }

    @Override public int getItemViewType(int position) {
        return "system".equals(getItem(position).optString("kind")) ? TYPE_SYSTEM : TYPE_USER;
    }

    @Override public boolean isEnabled(int position) { return false; }

    @Override public View getView(int position, View convertView, ViewGroup parent) {
        JSONObject row = getItem(position);
        if (getItemViewType(position) == TYPE_SYSTEM) {
            View view = convertView;
            if (view == null || view.getId() != R.id.roomChatSystemText)
                view = inflater.inflate(R.layout.item_room_chat_system, parent, false);
            ((TextView) view.findViewById(R.id.roomChatSystemText)).setText(row.optString("text"));
            return view;
        }

        View view = convertView;
        if (view == null || view.getId() == R.id.roomChatSystemText)
            view = inflater.inflate(R.layout.item_room_chat_message, parent, false);

        TextView avatarView = view.findViewById(R.id.roomChatAvatar);
        TextView nameView = view.findViewById(R.id.roomChatName);
        TextView roleView = view.findViewById(R.id.roomChatRole);
        TextView bubbleView = view.findViewById(R.id.roomChatBubble);
        String publicId = row.optString("publicId", "");
        String name = row.optString("name", "玩家");
        String avatar = row.optString("avatar", "");
        if (avatar.isEmpty()) avatar = Avatar.of(publicId);

        Avatar.apply(avatarView, name, avatar);
        avatarView.setContentDescription(name + " 的头像");
        nameView.setText(name);
        bubbleView.setText(row.optString("text"));
        String role = row.optString("role", "");
        if (role.isEmpty()) {
            roleView.setVisibility(View.GONE);
        } else {
            roleView.setText(role);
            roleView.setVisibility(View.VISIBLE);
        }

        if (publicId.isEmpty() || userClickListener == null) {
            avatarView.setOnClickListener(null);
            nameView.setOnClickListener(null);
            avatarView.setClickable(false);
            nameView.setClickable(false);
        } else {
            final String clickId = publicId;
            final String clickName = name;
            final String clickAvatar = avatar;
            View.OnClickListener click = v ->
                    userClickListener.onUserClick(clickId, clickName, clickAvatar);
            avatarView.setClickable(true);
            nameView.setClickable(true);
            avatarView.setOnClickListener(click);
            nameView.setOnClickListener(click);
        }
        return view;
    }
}
