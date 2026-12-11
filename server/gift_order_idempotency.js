'use strict';

function valueOf(row, keys) {
  for (const key of keys) {
    if (row && row[key] !== undefined && row[key] !== null) return row[key];
  }
  return '';
}

function identity(row) {
  const count = Number(valueOf(row, ['count', 'cnt', 'gift_count']));
  return {
    senderUid: String(valueOf(row, ['senderUid', 'uid', 'sender_user_id']) || '').trim(),
    receiverUid: String(valueOf(row, ['receiverUid', 'to_uid', 'receiver_user_id']) || '').trim(),
    giftId: String(valueOf(row, ['giftId', 'gift_id']) || '').trim(),
    count: Number.isSafeInteger(count) ? count : NaN,
    roomId: String(valueOf(row, ['roomId', 'room_id']) || '').trim().slice(0, 96),
  };
}

function matches(existing, requested) {
  if (!existing || !requested) return false;
  const stored = identity(existing);
  const next = identity(requested);
  return !!stored.senderUid
    && stored.senderUid === next.senderUid
    && stored.receiverUid === next.receiverUid
    && stored.giftId === next.giftId
    && Number.isSafeInteger(stored.count)
    && stored.count === next.count
    && stored.roomId === next.roomId;
}

module.exports = { identity, matches };
