/* 后台商品中心 -> 房间礼物目录的服务端读模型回归。 */
'use strict';

const path = require('path');
process.env.KM_DATA_FILE = path.join(__dirname, 'data', 'test-gift-catalog-bridge.json');
const store = require('./store');
const Gift = require('./gift');

let pass = 0;
let fail = 0;
function check(name, value) {
  if (value) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}

const sku = {
  skuId: 'sku_gift_catalog_bridge', tenantId: 'kaimaila', orgId: 'product',
  type: 'gift', status: 'PUBLISHED', name: '后台星焰',
  price: { currency: 'DIAMOND', amount: 37 },
  assets: { emoji: '🎆', effect: 'banner', fxStyle: 'confetti', color: '#123456' },
};
store.state.platform.ops = { catalog: { skus: [sku] } };
let list = Gift.giftCatalog();
let item = list.find(x => x.id === sku.skuId);
check('已发布的后台礼物进入房间礼物目录', !!item && item.price === 37 && item.name === '后台星焰');
check('礼物公开投影带有服务端特效配置', !!item && item.emoji === '🎆' && item.effect === 'banner'
  && item.fxStyle === 'confetti' && item.color === '#123456');
check('服务端送礼按动态目录解析 giftId', !!Gift.giftById(sku.skuId) && Gift.giftById(sku.skuId).price === 37);
check('后台礼物公开投影不泄露租户字段', !!item && !('tenantId' in item) && !('orgId' in item) && !('status' in item));

sku.status = 'OFFLINE';
list = Gift.giftCatalog();
check('下架礼物不再可购买或被 giftId 解析', !list.some(x => x.id === sku.skuId) && !Gift.giftById(sku.skuId));

console.log(`\n=== 汇总：通过 ${pass} / 失败 ${fail} ===`);
process.exit(fail ? 1 : 0);
