export const SOKO_CLIENT = String.raw`import { createTemplateApp, requestId, clearRequestId } from "./template-core.js";
document.querySelector("#explore")?.addEventListener("click",()=>{const target=document.querySelector("#browse");target.focus({preventScroll:true});target.scrollIntoView({block:"start"});});
const byId = id => document.getElementById(id);
const money = value => "TSh " + Number(value).toLocaleString("en-TZ");
const node = (tag, text) => { const el = document.createElement(tag); if (text !== undefined) el.textContent = text; return el; };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let catalog = [], cart = new Map(), submitted = false, sending = false;
try {
  const saved = JSON.parse(new URLSearchParams(location.hash.slice(1)).get("soko_cart") || "[]");
  if (Array.isArray(saved) && saved.length <= 20) for (const item of saved) {
    if (UUID.test(item.product_id) && Number.isInteger(item.quantity) && item.quantity >= 1 && item.quantity <= 20) cart.set(item.product_id.toLowerCase(), item.quantity);
  }
} catch {}
function items() { return [...cart].sort((a,b) => a[0].localeCompare(b[0])).map(([product_id,quantity]) => ({product_id,quantity})); }
function persistCart() {
  const params = new URLSearchParams(location.hash.slice(1));
  if (cart.size) params.set("soko_cart", JSON.stringify(items())); else params.delete("soko_cart");
  location.replace("#" + params.toString());
}
function renderCatalog() {
  const list = byId("soko-catalog"); list.replaceChildren();
  const search = byId("soko-search").value.trim().toLowerCase();
  for (const product of catalog.filter(p => (p.name + " " + p.description).toLowerCase().includes(search))) {
    const row = node("article"), copy = node("div");
    copy.append(node("strong", product.name), node("p", product.description));
    const add = node("button", "Add to cart"); add.type = "button"; add.disabled = submitted;
    add.addEventListener("click", () => {
      if (submitted || sending) return;
      const quantity = (cart.get(product.id) || 0) + 1;
      if (quantity > 20 || (!cart.has(product.id) && cart.size >= 20)) return app.message("Choose at most 20 products, with up to 20 of each.", true);
      cart.set(product.id, quantity); persistCart(); renderCart();
    });
    row.append(copy, node("strong", money(product.price_tzs)), add); list.append(row);
  }
  if (!list.childElementCount) list.append(node("p", catalog.length ? "No products match your search." : "The collection is being prepared. Please check back soon."));
}
function renderCart() {
  const list = byId("soko-cart"); list.replaceChildren(); let total = 0, known = true;
  for (const [id,quantity] of cart) {
    const product = catalog.find(p => p.id === id), row = node("article");
    const label = node("label", product?.name || "Previously selected product");
    const input = node("input"); input.type = "number"; input.min = "1"; input.max = "20"; input.step = "1"; input.value = String(quantity); input.disabled = submitted;
    input.addEventListener("change", () => {
      const value = Number(input.value);
      if (!Number.isInteger(value) || value < 1 || value > 20) { input.value = String(cart.get(id)); return; }
      if (submitted || sending) return;
      cart.set(id, value); persistCart(); renderCart();
    }); label.append(input);
    const remove = node("button", "Remove"); remove.type = "button"; remove.disabled = submitted;
    remove.addEventListener("click", () => { if (submitted || sending) return; cart.delete(id); persistCart(); renderCart(); });
    row.append(label, node("strong", product ? money(product.price_tzs * quantity) : "Price checked with your request"), remove); list.append(row);
    if (product) total += product.price_tzs * quantity; else known = false;
  }
  byId("soko-total").textContent = !cart.size ? "Your cart is empty." : known ? "Estimated total: " + money(total) : "Your earlier selection is ready for a safe retry. The store will verify the saved total.";
  byId("soko-checkout").querySelector('button[type="submit"]').disabled = submitted || !cart.size;
}
async function loadCatalog() {
  catalog = await app.rpc("soko_catalog", {}, { public: true });
  if (!Array.isArray(catalog)) throw Error("The catalogue could not be verified.");
  renderCatalog(); renderCart();
}
async function loadStaff() {
  const snapshot = await app.rpc("soko_staff_snapshot");
  const productList = byId("soko-products"); productList.replaceChildren();
  for (const product of snapshot.products) {
    const row = node("article"), edit = node("button", "Edit"); edit.type = "button";
    edit.addEventListener("click", () => {
      const form = byId("soko-product-form");
      for (const [key,value] of Object.entries({id:product.id,name:product.name,description:product.description,price:product.price_tzs,active:String(product.active)})) form.elements.namedItem(key).value = String(value);
      form.elements.namedItem("name").focus();
    });
    row.append(node("span", product.name + " · " + money(product.price_tzs) + (product.active ? " · Published" : " · Hidden")), edit); productList.append(row);
  }
  if (!snapshot.products.length) productList.append(node("p", "Add your first real product above."));
  const orders = byId("soko-orders"); orders.replaceChildren();
  for (const order of snapshot.orders) {
    const row = node("article"), copy = node("div");
    copy.append(node("strong", order.customer_name + " · " + money(order.total_tzs)), node("p", order.email), node("p", "Reference " + order.request_id),
      node("p", order.items.map(item => item.quantity + " × " + item.name + " at " + money(item.unit_price_tzs)).join("; ")), node("p", "Status: " + order.status));
    row.append(copy);
    const allowed = order.status === "pending" ? ["accepted","declined","cancelled"] : order.status === "accepted" ? ["fulfilled","cancelled"] : [];
    if (allowed.length) {
      const form = node("form"), select = node("select"); select.setAttribute("aria-label", "Next status for " + order.request_id);
      for (const status of allowed) { const option = node("option", status); option.value = status; select.append(option); }
      const save = node("button", "Update status"); save.type = "submit"; form.append(select,save);
      form.addEventListener("submit", event => { event.preventDefault(); app.run(async () => {
        await app.rpc("soko_set_order_status", {p_request_id:order.request_id,p_expected_status:order.status,p_status:select.value});
        await loadStaff(); app.message("Order request updated. No payment was collected.");
      }); }); row.append(form);
    }
    orders.append(row);
  }
  if (!snapshot.orders.length) orders.append(node("p", "No order requests yet."));
}
let app;
app = createTemplateApp({
  onPublicReady: async () => { await Promise.resolve(); await loadCatalog(); },
  onReady: async () => { await Promise.resolve(); await loadStaff(); },
  onLogout: () => { byId("soko-products").replaceChildren(); byId("soko-orders").replaceChildren(); byId("soko-product-form").reset(); byId("soko-product-form").elements.namedItem("id").value = ""; }
});
byId("soko-search").addEventListener("input", renderCatalog);
byId("soko-checkout").addEventListener("submit", async event => {
  event.preventDefault(); if (sending || submitted || !cart.size) return;
  sending = true;
  const form = event.currentTarget, values = new FormData(form);
  const payload = {p_name:String(values.get("name") || "").trim(),p_email:String(values.get("email") || "").trim().toLowerCase(),p_items:items()};
  byId("soko-checkout-fields").disabled = true;
  await app.run(async () => {
    try {
      const id = await requestId("soko-order", payload); persistCart();
      byId("soko-order-status").textContent = "Sending your order request…";
      const result = await app.rpc("soko_request_order", {p_request_id:id,...payload}, {public:true});
      if (result?.request_id !== id || !Number.isSafeInteger(result.total_tzs) || result.total_tzs < 1
        || !["pending","accepted","declined","fulfilled","cancelled"].includes(result.status)) throw Error("The order receipt could not be verified.");
      submitted = true;
      byId("soko-order-status").textContent = "Order request received. Reference " + id + ". Saved total: " + money(result.total_tzs) + ". Status: " + result.status + ". No money was charged. The store will confirm availability and delivery.";
      byId("soko-new-order").hidden = false; renderCart(); renderCatalog();
    } catch (error) {
      byId("soko-order-status").textContent = "Could not confirm your order request. Keep this page and retry with the same cart, name and email to avoid a duplicate.";
      throw error;
    }
  });
  sending = false; byId("soko-checkout-fields").disabled = submitted;
});
byId("soko-new-order").addEventListener("click", () => {
  if (sending || !submitted) return;
  clearRequestId("soko-order"); submitted = false; cart.clear(); persistCart();
  byId("soko-checkout").reset(); byId("soko-checkout-fields").disabled = false; byId("soko-new-order").hidden = true;
  byId("soko-order-status").textContent = "Choose products for your next order request."; renderCart(); renderCatalog();
});
byId("soko-product-form").addEventListener("submit", event => {
  event.preventDefault(); const form = event.currentTarget, values = new FormData(form);
  app.run(async () => {
    const payload = {p_name:String(values.get("name")).trim(),p_description:String(values.get("description")).trim(),p_price_tzs:Number(values.get("price")),p_active:values.get("active") === "true"};
    const id = String(values.get("id") || "") || await requestId("soko-product",payload);
    const saved = await app.rpc("soko_save_product",{p_id:id,...payload});
    if (saved !== id) throw Error("Product save was not verified.");
    form.elements.namedItem("id").value = id;
    await Promise.all([loadStaff(),loadCatalog()]); app.message("Product saved.");
  });
});
byId("soko-product-clear").addEventListener("click", () => { byId("soko-product-form").reset(); byId("soko-product-form").elements.namedItem("id").value = ""; clearRequestId("soko-product"); });
renderCart();
`;
