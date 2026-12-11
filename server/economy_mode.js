'use strict';

/** Keep gift issuance and production preflight on the same effective-mode rule. */
function isTestEconomyEnabled(env = process.env) {
  return env.KM_TEST_ECONOMY === '1'
    || (env.KM_PRODUCTION !== '1' && (env.KM_CLOUD === '0' || !!env.KM_DATA_FILE));
}

module.exports = { isTestEconomyEnabled };
