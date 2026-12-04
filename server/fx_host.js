'use strict';
const WebSocket = require('ws');
const fs = require('fs');
const ws = new WebSocket('ws://127.0.0.1:3000');
let roomId = null;
ws.on('open', () => {
  ws.send(JSON.stringify({t:'hello', uid:'fxhost3', name:'特效房主'}));
  // 直接加入真机所在的房间 187431
  setTimeout(() => ws.send(JSON.stringify({t:'room_join', roomId:'187431'})), 400);
});
ws.on('message', d => {
  const m = JSON.parse(d);
  if (m.t === 'room_joined') { roomId = m.room.id; console.log('JOINED=' + roomId); }
  if (m.t === 'gift_ok') console.log('GIFT_OK cost=' + m.cost + ' balance=' + m.balance + (m.err?' err='+m.err:''));
  if (m.t === 'err') console.log('ERR=' + m.msg);
});
setInterval(() => {
  if (fs.existsSync('send_fx.trigger') && roomId) {
    fs.unlinkSync('send_fx.trigger');
    ws.send(JSON.stringify({t:'gift_send', giftId:'crown', count:1, to:'', clientOrderId:'fx_'+Date.now()}));
    console.log('GIFT_SENT'); fs.writeFileSync('fx_sent.flag','1');
  }
}, 400);
