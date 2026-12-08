import { templateStaffSql, templateHtml, TEMPLATE_CORE } from "./shared.ts";
import { SOKO_SQL } from "./soko-sql.ts";
import { SOKO_CLIENT } from "./soko-client.ts";

export const SOKO_MIGRATION = "supabase/migrations/0001_soko.sql";
const publicContent = `<section aria-labelledby="catalog-title"><h2 id="catalog-title">The collection</h2>
<label>Find a product<input id="soko-search" type="search" placeholder="Search the collection"></label>
<div id="soko-catalog" class="list"><p>Connect the store database to load the collection.</p></div></section>
<section aria-labelledby="cart-title"><h2 id="cart-title">Your cart</h2><div id="soko-cart" class="list"></div>
<p id="soko-total">Your cart is empty.</p><form id="soko-checkout"><fieldset id="soko-checkout-fields">
<legend>Send an order request</legend><label>Name<input name="name" autocomplete="name" minlength="2" maxlength="120" required></label>
<label>Email<input name="email" type="email" autocomplete="email" maxlength="254" required></label>
<button type="submit">Send order request</button></fieldset></form>
<p id="soko-order-status" role="status">The store will confirm availability and delivery. Sending a request does not charge you.</p>
<button id="soko-new-order" type="button" hidden>Start another order</button></section>`;
const content = `<section><h2>Products</h2><form id="soko-product-form"><input name="id" type="hidden">
<label>Product name<input name="name" maxlength="160" required></label><label>Description<textarea name="description" maxlength="2000"></textarea></label>
<label>Price (TSh)<input name="price" type="number" min="1" max="1000000000" step="1" required></label>
<label>Visibility<select name="active"><option value="true">Published</option><option value="false">Hidden</option></select></label>
<button type="submit">Save product</button><button id="soko-product-clear" type="button">Clear editor</button></form>
<div id="soko-products" class="list"></div></section>
<section><h2>Order requests</h2><p>Confirm availability with the customer before accepting a request. Payment collection is not connected.</p>
<div id="soko-orders" class="list"></div></section>
<style>#soko-checkout fieldset{border:0;display:flex;flex-wrap:wrap;align-items:end;gap:12px;padding:0;min-width:0}#soko-checkout legend{font-weight:700;margin-bottom:10px}
#soko-cart input{width:72px}#soko-product-form textarea{min-height:70px;font:inherit}#soko-orders article{align-items:flex-start}
#soko-orders p{margin:4px 0;overflow-wrap:anywhere}#soko-order-status{overflow-wrap:anywhere}button:disabled{opacity:.6;cursor:not-allowed}
@media(max-width:540px){#soko-checkout label,#soko-checkout button,#soko-product-form label{width:100%}#soko-checkout input{width:100%}}</style>`;

export function sokoFiles(ownerEmail: string): Record<string, string> {
  return {
    "index.html": templateHtml({ id: "soko", title: "Soko Studio", subtitle: "Discover the collection. Request your order.", content, publicContent }),
    "app.js": SOKO_CLIENT,
    "template-core.js": TEMPLATE_CORE,
    [SOKO_MIGRATION]: "begin;\n" + templateStaffSql(ownerEmail) + SOKO_SQL + "\ncommit;\n",
  };
}
