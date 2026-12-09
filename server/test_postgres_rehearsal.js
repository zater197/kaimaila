'use strict';

const assert = require('assert');
const { REQUIRED_COLUMNS, REQUIRED_UNIQUES, schemaDiff } = require('./postgres_rehearsal');

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`✗ ${name}: ${error.message}`);
  }
}

const tables = Object.keys(REQUIRED_COLUMNS).map(table_name => ({ table_name }));
const columns = Object.entries(REQUIRED_COLUMNS).flatMap(([table_name, required]) => required.map(column_name => ({ table_name, column_name })));
const uniques = REQUIRED_UNIQUES.map(([table_name, columnsForTable]) => ({ table_name, columns: columnsForTable }));

test('完整 schema 通过', () => {
  const diff = schemaDiff(tables, columns, uniques);
  assert.deepStrictEqual(diff, { missingTables: [], missingColumns: [], missingUniques: [] });
});

test('缺表会阻断', () => {
  const diff = schemaDiff(tables.slice(1), columns, uniques);
  assert(diff.missingTables.includes('km_users'));
});

test('缺列会阻断', () => {
  const diff = schemaDiff(tables, columns.filter(row => row.column_name !== 'payload'), uniques);
  assert(diff.missingColumns.includes('km_state_projections.payload'));
});

test('缺幂等唯一约束会阻断', () => {
  const diff = schemaDiff(tables, columns, uniques.slice(1));
  assert(diff.missingUniques.includes('km_users(public_id)'));
});

test('列顺序必须匹配复合唯一约束', () => {
  const reversed = uniques.map(row => row.table_name === 'km_idempotency_keys'
    ? { ...row, columns: [...row.columns].reverse() } : row);
  const diff = schemaDiff(tables, columns, reversed);
  assert(diff.missingUniques.includes('km_idempotency_keys(scope,actor_user_id,request_key)'));
});

test('多余列不影响迁移兼容', () => {
  const diff = schemaDiff(tables, [...columns, { table_name: 'km_users', column_name: 'future_column' }], uniques);
  assert.deepStrictEqual(diff, { missingTables: [], missingColumns: [], missingUniques: [] });
});

test('未知表不改变核心检查', () => {
  const diff = schemaDiff([...tables, { table_name: 'future_projection' }], columns, uniques);
  assert.deepStrictEqual(diff, { missingTables: [], missingColumns: [], missingUniques: [] });
});

test('重复列只按集合判断', () => {
  const diff = schemaDiff(tables, [...columns, { table_name: 'km_users', column_name: 'user_id' }], uniques);
  assert.deepStrictEqual(diff, { missingTables: [], missingColumns: [], missingUniques: [] });
});

console.log(`结果: ${passed}/${passed + failed}`);
process.exitCode = failed ? 1 : 0;
