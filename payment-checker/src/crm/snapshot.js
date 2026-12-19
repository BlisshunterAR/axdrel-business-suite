// Turn the CRM data into a small, fixed snapshot: orders and their payments.
// Totals are worked out with the same rules as the CRM (server.js
// calculateOrderTotals / paymentPaid), then kept in whole cents.

const ORDER_CANCELED = ['Canceled', 'Cancelled'];

const roundMoney = v => Math.round(Number(v || 0) * 100) / 100;
const toCents = v => Math.round(roundMoney(v) * 100);

function lineAmounts(item) {
  const amount = Number(item.qty || 0) * Number(item.unitPrice || 0);
  const rate = Number(item.taxRate || 0) / 100;
  if (item.taxIncluded) { const net = amount / (1 + rate); return { net, tax: amount - net }; }
  return { net: amount, tax: amount * rate };
}

export function orderTotals(order, creditNotes) {
  const parts = (order.items || []).map(lineAmounts);
  let subtotal = parts.reduce((s, p) => s + p.net, 0);
  let tax = parts.reduce((s, p) => s + p.tax, 0);
  const gross = subtotal + tax;
  const d = order.discount || {};
  const type = d.type === 'percent' ? 'percent' : 'amount';
  let value = roundMoney(Math.max(0, Number(d.value) || 0));
  if (type === 'percent') value = Math.min(100, value);
  const discountAmount = roundMoney(Math.min(gross, type === 'percent' ? gross * value / 100 : value));
  if (discountAmount > 0 && gross > 0) { const f = (gross - discountAmount) / gross; subtotal *= f; tax *= f; }
  const paid = (order.payments || []).reduce((s, p) => s + Number(p.amount || 0), 0);
  const credited = creditNotes.reduce((s, n) => s + Number(n.total || 0), 0);
  return {
    total: toCents(roundMoney(subtotal) + roundMoney(tax)),
    paid: toCents(paid),
    credited: toCents(credited),
    balance: toCents(roundMoney(subtotal + tax - credited - paid)),
  };
}

/** @param {{user:object, data:object}} state  the CRM's /api/state answer */
export function buildSnapshot(state, { crmUrl, takenAt = new Date().toISOString() } = {}) {
  const db = state.data || {};
  const defaultCurrency = db.settings?.defaultCurrency || 'SRD';
  const customers = new Map((db.customers || []).map(c => [c.id, c]));
  const users = new Map((db.users || []).map(u => [u.id, u.name || u.username || '']));
  const byOrder = (list) => {
    const m = new Map();
    for (const x of list || []) { if (!x.orderId) continue; if (!m.has(x.orderId)) m.set(x.orderId, []); m.get(x.orderId).push(x); }
    return m;
  };
  const invoices = byOrder(db.invoices);
  const quotes = byOrder(db.quotes);
  const credits = byOrder(db.creditNotes);

  const orders = [];
  const payments = [];
  for (const o of db.orders || []) {
    const t = orderTotals(o, credits.get(o.id) || []);
    const customer = customers.get(o.customerId);
    const currency = o.currency || defaultCurrency;
    const order = {
      id: o.id,
      number: o.number || '',
      status: o.status || '',
      canceled: ORDER_CANCELED.includes(o.status),
      customerName: customer?.name || o.customerName || '',
      customerPhone: customer?.phone || '',
      currency,
      createdAt: String(o.createdAt || '').slice(0, 10),
      invoiceNumbers: (invoices.get(o.id) || []).map(i => i.number).filter(Boolean),
      quoteNumbers: (quotes.get(o.id) || []).map(q => q.number).filter(Boolean),
      ...t,
    };
    orders.push(order);
    for (const p of o.payments || []) {
      const own = p.currency && p.paidAmount != null;
      const sign = Number(p.amount) < 0 ? -1 : 1;
      payments.push({
        id: p.id,
        orderId: o.id,
        orderNumber: order.number,
        customerName: order.customerName,
        date: String(p.date || p.createdAt || '').slice(0, 10),
        method: p.method || 'Other',
        orderAmount: toCents(p.amount),
        orderCurrency: currency,
        // the money that really changed hands
        currency: own ? p.currency : currency,
        amount: own ? toCents(Number(p.paidAmount) * sign) : toCents(p.amount),
        refund: Boolean(p.refund) || Number(p.amount) < 0,
        reference: p.reference || '',
        bookedBy: users.get(p.collectedBy || p.actorId) || '',
        onSite: Boolean(p.onSite),
        createdAt: p.createdAt || '',
      });
    }
  }
  return {
    takenAt,
    crmUrl: crmUrl || '',
    company: db.settings?.companyName || '',
    takenBy: state.user ? { name: state.user.name, username: state.user.username } : null,
    defaultCurrency,
    orders,
    payments,
  };
}
