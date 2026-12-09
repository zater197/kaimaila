/* 后台商品中心 -> 用户装扮目录的读模型边界回归。 */
'use strict';

const path = require('path');
process.env.KM_DATA_FILE = path.join(__dirname, 'data', 'test-asset-catalog-bridge.json');
const store = require('./store');
const Platform = require('./platform');

let pass = 0;
let fail = 0;
function check(name, value) {
  if (value) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}

const sku = {
  skuId: 'sku_frame_catalog_bridge', tenantId: 'kaimaila', orgId: 'product',
  type: 'avatar_frame', status: 'PUBLISHED', name: '后台星尘框',
  description: '由商品中心发布的头像框',
  price: { currency: 'DIAMOND', amount: 77 },
  assets: { icon: 'asset://frame/catalog-star' },
};
store.state.platform.ops = { catalog: { skus: [sku] } };
let view = Platform.assetCatalogView('bridge-user');
let item = view.items.find(x => x.id === sku.skuId);
check('已发布的后台头像框进入用户装扮目录', !!item && item.slot === 'frame' && item.price === 77);
check('公开投影不泄露租户和内部商品字段', !!item && !('tenantId' in item) && !('orgId' in item) && !('status' in item));
check('商品素材只以受控公开字段下发', !!item && item.icon === 'asset://frame/catalog-star' && item.source === 'catalog');

sku.status = 'OFFLINE';
view = Platform.assetCatalogView('bridge-user');
check('下架商品不再出现在可购买目录', !view.items.some(x => x.id === sku.skuId));

store.state.platform.assetInventories['bridge-user'] = {
  owned: ['frame_basic', sku.skuId],
  wearing: { frame: sku.skuId, banner: '', mount: '', aura: '' },
};
view = Platform.assetCatalogView('bridge-user');
item = view.items.find(x => x.id === sku.skuId);
check('已拥有的历史装扮仍可见但标记为不可购买', !!item && item.owned && item.wearing && item.available === false);

console.log(`\n=== 汇总：通过 ${pass} / 失败 ${fail} ===`);
process.exit(fail ? 1 : 0);
