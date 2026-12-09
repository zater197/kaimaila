/* 后台商品中心 -> 关系戒指商城的服务端读模型回归。 */
'use strict';

const path = require('path');
process.env.KM_DATA_FILE = path.join(__dirname, 'data', 'test-ring-catalog-bridge.json');
const store = require('./store');
const Platform = require('./platform');

let pass = 0;
let fail = 0;
function check(name, value) {
  if (value) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}

const sku = {
  skuId: 'sku_ring_catalog_bridge', tenantId: 'kaimaila', orgId: 'product',
  type: 'ring', status: 'PUBLISHED', name: '后台星愿戒',
  price: { currency: 'DIAMOND', amount: 888 },
  metadata: { grade: 'S', durationDays: '45' },
};
store.state.platform.ops = { catalog: { skus: [sku] } };
let catalog = Platform.ringCatalogView();
let item = catalog.shop.find(x => x.skuId === sku.skuId);
check('已发布的后台戒指进入关系商城', !!item && item.price === 888 && item.grade === 'S');
check('戒指有效期由服务端元数据规范化', !!item && item.durationDays === 45 && item.source === 'catalog');
check('戒指公开目录不泄露租户和审核字段', !!item && !('tenantId' in item) && !('orgId' in item) && !('status' in item));

sku.status = 'OFFLINE';
catalog = Platform.ringCatalogView();
check('下架戒指不再出现在可购买商城', !catalog.shop.some(x => x.skuId === sku.skuId));
check('特殊礼物戒指规则仍独立保留', catalog.special.some(x => x.giftId === 'heart' && x.pity === 1000));

console.log(`\n=== 汇总：通过 ${pass} / 失败 ${fail} ===`);
process.exit(fail ? 1 : 0);
