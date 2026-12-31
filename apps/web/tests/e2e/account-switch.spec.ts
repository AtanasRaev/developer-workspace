import {cleanAccounts,prepareAccounts,reads,sameAccount,switchDuringRequest,writes,type Accounts} from "./support/account-switch";
import {test} from "./support/fixtures";

let data:Accounts;
test.beforeAll(async({browser})=>{data=await prepareAccounts(browser);});
test.afterAll(cleanAccounts);

for (const [kind,rows] of [["write",writes],["read",reads]] as const) {
  for(const row of rows) {
    test(kind+" stays with the rendered account: "+row.name,async({page})=>{
      await switchDuringRequest(page,data,row);
    });
  }
}
test("a new session for the same account works across Back and Forward",async({page})=>{
  await sameAccount(page,data);
});
