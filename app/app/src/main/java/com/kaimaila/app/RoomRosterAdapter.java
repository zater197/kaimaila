package com.kaimaila.app;

import android.content.Context;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.BaseAdapter;
import android.widget.TextView;

import org.json.JSONObject;

import java.util.List;

/** 房间成员名单：以公开资料展示，不把内部用户标识带入界面。 */
public final class RoomRosterAdapter extends BaseAdapter {
    private final LayoutInflater inflater;
    private final List<JSONObject> rows;

    public RoomRosterAdapter(Context context, List<JSONObject> rows) {
        this.inflater = LayoutInflater.from(context);
        this.rows = rows;
    }

    @Override public int getCount() { return rows.size(); }
    @Override public JSONObject getItem(int position) { return rows.get(position); }
    @Override public long getItemId(int position) { return position; }

    @Override public View getView(int position, View convertView, ViewGroup parent) {
        View row = convertView;
        if (row == null) row = inflater.inflate(R.layout.item_room_roster_member, parent, false);

        JSONObject member = getItem(position);
        String name = member.optString("name", "玩家");
        String publicId = member.optString("publicId", "");
        String avatar = member.optString("avatar", "");
        TextView avatarView = row.findViewById(R.id.rosterAvatar);
        TextView nameView = row.findViewById(R.id.rosterName);
        TextView idView = row.findViewById(R.id.rosterPublicId);
        TextView placeView = row.findViewById(R.id.rosterPlace);
        TextView roleView = row.findViewById(R.id.rosterRole);

        Avatar.apply(avatarView, name, avatar);
        nameView.setText(name);
        idView.setText(publicId.isEmpty() ? "" : "开麦号 " + publicId);
        placeView.setText(member.optString("place", ""));
        String role = member.optString("role", "");
        if (role.isEmpty()) {
            roleView.setVisibility(View.GONE);
        } else {
            roleView.setText(role);
            roleView.setVisibility(View.VISIBLE);
        }
        row.setContentDescription(name + " · " + member.optString("place", "")
                + (role.isEmpty() ? "" : " · " + role) + " · 点击查看资料和互动");
        return row;
    }
}
