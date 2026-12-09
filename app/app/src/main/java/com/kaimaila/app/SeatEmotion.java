package com.kaimaila.app;

/**
 * 麦位情绪的轻量展示目录。服务端以 id 为权威，客户端不接受任意文本。
 */
final class SeatEmotion {
    static final String[] IDS = {
            "happy", "laugh", "love", "wow", "shy", "cry", "angry", "think",
            "clap", "party", "fire", "sleepy", "like", "question", "cool", "pray"
    };
    static final String[] EMOJIS = {
            "😀", "😂", "💗", "😮", "😊", "😭", "😤", "🤔",
            "👏", "🎉", "🔥", "😴", "👍", "❓", "😎", "🙏"
    };
    static final String[] LABELS = {
            "开心", "笑死", "心动", "惊讶", "害羞", "委屈", "生气", "思考",
            "鼓掌", "庆祝", "热烈", "困了", "赞", "疑问", "酷", "拜托"
    };

    private SeatEmotion() { }

    static String emoji(String id) {
        for (int i = 0; i < IDS.length; i++) if (IDS[i].equals(id)) return EMOJIS[i];
        return "";
    }

    static String label(String id) {
        for (int i = 0; i < IDS.length; i++) if (IDS[i].equals(id)) return LABELS[i];
        return "情绪";
    }
}
