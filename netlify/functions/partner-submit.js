const { PARTNERSHIP_TYPES, config, json, sameOrigin, supabaseFetch } = require('../lib/shared');

const FORM_TYPE_MAP = {
  'Prayers for the ministry': 'Prayer Partners',
  'Weekly giving': 'Weekly Donations',
  'Monthly giving': 'Monthly Donations',
  'A one time gift for now': 'One-Time Gift'
};
const FIELD_LIMITS = {
  name: 120, email: 254, phone: 30, mailing_address: 180, city: 100, state_province: 100,
  postal_code: 20, partner_type: 40, organization_name: 150, pastor_name: 120,
  weekly_amount: 20, monthly_amount_choice: 30, monthly_custom_amount: 20,
  monthly_effective_date: 20, increase_monthly_pledge: 10, current_monthly_pledge: 20,
  new_monthly_pledge: 20, pledge_increase_effective_date: 20, one_time_amount: 20,
  electronic_signature: 120, pledge_continuation_confirmation: 20, subject: 160, from_name: 80
};

function clean(value, maxLength) {
  return value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maxLength);
}

function parseForm(event) {
  if (!event.body || event.body.length > 20000) return null;
  return new URLSearchParams(event.body);
}

function required(fields, key) {
  return typeof fields[key] === 'string' && fields[key].trim().length > 0;
}

function validAmount(value) {
  if (typeof value !== 'string' || value.trim() === '') return false;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 1 && amount <= 100000;
}

function validate(fields, types) {
  if (!types.length || !required(fields, 'name') || !required(fields, 'email') || !required(fields, 'phone')) return false;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email)) return false;
  if (!required(fields, 'mailing_address') || !required(fields, 'city') || !required(fields, 'state_province') || !required(fields, 'postal_code') || !required(fields, 'partner_type')) return false;
  if (fields.partner_type === 'Church or organization' && (!required(fields, 'organization_name') || !required(fields, 'pastor_name'))) return false;
  if (types.includes('Weekly Donations') && !validAmount(fields.weekly_amount)) return false;
  if (types.includes('Monthly Donations')) {
    if (!required(fields, 'increase_monthly_pledge')) return false;
    if (fields.increase_monthly_pledge === 'Yes') {
      if (!validAmount(fields.current_monthly_pledge) || !validAmount(fields.new_monthly_pledge) || !required(fields, 'pledge_increase_effective_date')) return false;
      if (Number(fields.new_monthly_pledge) <= Number(fields.current_monthly_pledge)) return false;
    } else {
      if (!required(fields, 'monthly_amount_choice') || !required(fields, 'monthly_effective_date')) return false;
      if (fields.monthly_amount_choice === 'Other Amount' && !validAmount(fields.monthly_custom_amount)) return false;
    }
  }
  if (types.includes('One-Time Gift') && !validAmount(fields.one_time_amount)) return false;
  if (types.some((type) => type !== 'One-Time Gift') && (!required(fields, 'electronic_signature') || fields.pledge_continuation_confirmation !== 'Confirmed')) return false;
  return true;
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed.' }, { Allow: 'POST' });
  if (!sameOrigin(event)) return json(403, { error: 'Request origin is not allowed.' });
  const form = parseForm(event);
  if (!form) return json(413, { error: 'The submission is too large. Please shorten the information and try again.' });

  if (form.get('botcheck')) return json(400, { error: 'Spam submission rejected.' });

  const fields = {};
  const savedFields = {};
  for (const [key, raw] of form.entries()) {
    if (!/^[a-zA-Z0-9_\[\]-]{1,80}$/.test(key) || key === 'access_key') continue;
    const value = clean(raw, FIELD_LIMITS[key] || 2000);
    if (key === 'partnership_type[]') {
      if (!savedFields[key]) savedFields[key] = [];
      savedFields[key].push(value);
    } else {
      fields[key] = value;
      savedFields[key] = value;
    }
  }

  const selectedTypes = [...new Set((savedFields['partnership_type[]'] || []).map((value) => FORM_TYPE_MAP[value]).filter(Boolean))];
  if (!validate(fields, selectedTypes)) return json(400, { error: 'Please review the required information and try again.' });

  let settings;
  try { settings = config(); } catch (_) { return json(503, { error: 'Registration storage is not configured. Your details were not submitted.' }); }

  const record = {
    full_name: fields.name,
    email: fields.email.toLowerCase(),
    phone: fields.phone,
    mailing_address: fields.mailing_address,
    partnership_types: selectedTypes.filter((type) => PARTNERSHIP_TYPES.includes(type)),
    form_fields: savedFields,
    status: 'New'
  };

  try {
    const stored = await supabaseFetch('/rest/v1/partner_registrations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify(record)
    }, true);
    if (!stored.response.ok) return json(503, { error: 'We could not securely save your registration. Your form has not been cleared; please try again.' });
  } catch (_) {
    return json(503, { error: 'We could not securely save your registration. Your form has not been cleared; please try again.' });
  }

  let emailSent = false;
  const emailKey = process.env.WEB3FORMS_ACCESS_KEY;
  if (emailKey) {
    try {
      const message = new FormData();
      for (const [key, value] of Object.entries(savedFields)) {
        for (const entry of Array.isArray(value) ? value : [value]) message.append(key, entry);
      }
      message.set('access_key', emailKey);
      const response = await fetch('https://api.web3forms.com/submit', {
        method: 'POST', body: message, signal: AbortSignal.timeout(12000)
      });
      const result = await response.json().catch(() => ({}));
      emailSent = response.ok && result.success === true;
    } catch (_) {}
  }

  return json(200, {
    success: true,
    emailSent,
    message: emailSent
      ? 'Thank you! Your details were saved and sent successfully.'
      : 'Your registration was saved, but the email notification could not be sent. Please contact WMW directly.'
  });
};