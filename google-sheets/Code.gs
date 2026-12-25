/**
 * Bound to your private response spreadsheet via Extensions > Apps Script.
 * Already configured for Sasha and Eytan’s response spreadsheet and website.
 * Paste this whole file into Extensions > Apps Script, save, and deploy as a web app.
 * Run enableConfirmationEmails once as the owner to authorize sending and enable the queue.
 * Execute as: Me. Access: Anyone. Keep the spreadsheet itself private.
 */
function doPost(e) {
  var properties = PropertiesService.getScriptProperties();
  var settings = properties.getProperties();
  var primaryOrigin = settings.SITE_ORIGIN || 'https://june-twenty-save-the-date-2027.islerd.chatgpt.site';
  var data = (e && e.parameter) || {};
  var origin = String(data.siteOrigin || primaryOrigin);
  var allowedOrigins = [primaryOrigin, 'https://june-twenty-save-the-date-2027.islerd.chatgpt.site', 'https://sashaisler.github.io'];
  if (!/^https:\/\/[^/]+$/.test(origin) || allowedOrigins.indexOf(origin) === -1) {
    return HtmlService.createHtmlOutput('This website is not configured to receive submission confirmations.');
  }
  var requestId = String(data.requestId || '').slice(0, 50);
  var ok = false;
  var emailStatus = 'not_requested';
  var lock;
  try {
    if (!e || Number(e.contentLength) > 12000 || data.website) throw new Error('Invalid request');
    if (!/^[a-f0-9-]{36}$/.test(requestId)) throw new Error('Invalid request ID');
    var limits = { firstName: 100, lastName: 100, mailingAddress: 250, street: 250, unit: 100, city: 100, region: 100, postalCode: 30, country: 100, partnerName: 200, title: 100, titleOther: 100, email: 254 };
    var clean = {};
    Object.keys(limits).forEach(function(key) {
      var value = String(data[key] || '').trim();
      if (value.length > limits[key]) throw new Error('Field too long');
      clean[key] = value;
    });
    ['firstName', 'lastName', 'email'].forEach(function(key) {
      if (!clean[key]) throw new Error('Missing required field');
    });
    // Keep accepting already-open forms while new forms submit one complete address.
    if (clean.mailingAddress) {
      clean.street = clean.mailingAddress;
      clean.unit = clean.city = clean.region = clean.postalCode = clean.country = '';
    } else {
      ['street', 'city', 'region', 'postalCode', 'country'].forEach(function(key) {
        if (!clean[key]) throw new Error('Missing required field');
      });
    }
    if (!/^[^\s@]+@[^\s@]+$/.test(clean.email)) throw new Error('Invalid email address');
    if (data.hasPartner === 'yes' && !clean.partnerName) throw new Error('Missing partner name');
    if (data.hasPartner !== 'yes') clean.partnerName = '';
    if (['', 'Mr.', 'Mrs.', 'Ms.', 'Rabbi', 'Dr.', 'Other'].indexOf(clean.title) === -1) throw new Error('Invalid title');
    if (clean.title === 'Other') {
      if (!clean.titleOther) throw new Error('Missing custom title');
      clean.title = clean.titleOther;
    }
    if (['yes', 'maybe', 'no'].indexOf(data.attendance) === -1) throw new Error('Invalid attendance');
    var spreadsheetId = settings.SPREADSHEET_ID || '1vFlW31srW1Y-NUID5nPAWbvNnkK2LUttqqhWI_r7h5g';
    if (!spreadsheetId) throw new Error('Missing spreadsheet');
    lock = LockService.getScriptLock();
    lock.waitLock(20000);
    var spreadsheet = SpreadsheetApp.openById(spreadsheetId);
    var sheet = spreadsheet.getSheetByName('Guest responses') || spreadsheet.insertSheet('Guest responses');
    var lastRow = sheet.getLastRow();
    if (lastRow === 0) {
      sheet.appendRow(['Received', '', 'First name', 'Last name', 'Partner name', 'Street', 'Apartment / suite', 'City', 'State / region', 'ZIP / postal code', 'Country', 'Likely attendance', 'Title', 'Email Address']);
      sheet.setFrozenRows(1);
      sheet.getRange(1, 1, 1, 14).setFontWeight('bold').setBackground('#ead0d0');
      lastRow = 1;
    }
    // Read headers in one operation and keep the existing guest-column positions.
    var headers = sheet.getRange(1, 1, 1, 17).getValues()[0];
    var layout = responseLayout_(sheet, headers);
    var titleHeader = sheet.getRange(1, layout.title);
    var existingTitleHeader = headers[layout.title - 1];
    if (!existingTitleHeader) titleHeader.setValue('Title').setFontWeight('bold').setBackground('#ead0d0');
    else if (existingTitleHeader !== 'Title') throw new Error('Unexpected response column');
    var emailHeader = sheet.getRange(1, layout.email);
    var existingEmailHeader = headers[layout.email - 1];
    if (!existingEmailHeader) emailHeader.setValue('Email Address').setFontWeight('bold').setBackground('#ead0d0');
    else if (existingEmailHeader !== 'Email Address') throw new Error('Unexpected response column');
    ensureConfirmationColumns_(sheet, layout, headers);
    var dedupeKey = 'RESPONSE_DEDUPE_' + requestId;
    // Keep matching retries for a short period without recording IDs in the sheet.
    var alreadySaved = !!settings[dedupeKey];
    // Previously submitted forms may still be retried during the transition.
    var legacyDuplicate = !alreadySaved && lastRow > 1 && sheet.getRange(2, 2, lastRow - 1, 1).createTextFinder(requestId).matchEntireCell(true).findNext();
    var responseRow = legacyDuplicate ? legacyDuplicate.getRow() : lastRow + 1;
    if (!alreadySaved && !legacyDuplicate) {
      // The leading apostrophe tells Sheets to treat every user-supplied value literally.
      // This prevents formulas and automatic conversion of ZIPs, units, and street numbers.
      var safe = function(value) { return value ? "'" + value : ''; };
      var attendance = { yes: 'Yes', maybe: 'Not sure yet', no: 'No' };
      // Mailing addresses are text. Preserve leading zeros in ZIP codes and unit numbers.
      sheet.getRange(responseRow, 3, 1, layout.email - 2).setNumberFormat('@');
      var address = clean.street;
      // Old forms send separate address parts; retain all of them on the compact sheet.
      if (layout.compact && !clean.mailingAddress) address = [clean.street, clean.unit, clean.city, clean.region, clean.postalCode, clean.country].filter(Boolean).join(', ');
      var prefix = [new Date(), ''];
      if (layout.titleFirst) prefix.push(safe(clean.title));
      prefix = prefix.concat([safe(clean.firstName), safe(clean.lastName), safe(clean.partnerName), safe(address)]);
      if (!layout.compact) prefix = prefix.concat([safe(clean.unit), safe(clean.city), safe(clean.region), safe(clean.postalCode), safe(clean.country)]);
      prefix.push(attendance[data.attendance]);
      if (!layout.titleFirst) prefix.push(safe(clean.title));
      sheet.appendRow(prefix.concat([safe(clean.email), 'Queued', '', 0]));
      // A saved row is successful even if temporary duplicate tracking is unavailable.
      try { properties.setProperty(dedupeKey, String(Date.now())); pruneDedupeKeys_(properties); } catch (trackingError) { /* A retry may need manual review. */ }
    }
    ok = true;
    // Email failure must never turn a successfully saved response into a failed submission.
    // Do not use a stored row number: the owner may have sorted the sheet since saving.
    // The hourly queue will handle any unsent email for a repeated new submission.
    try { emailStatus = alreadySaved ? 'pending' : sendConfirmationForRow_(sheet, responseRow, layout, settings); }
    catch (emailError) { emailStatus = 'pending'; }
  } catch (error) {
    // Never expose guest details or internal error messages to the browser.
    ok = false;
  } finally {
    if (lock && lock.hasLock()) lock.releaseLock();
  }
  // Native cross-origin form POST + a verified acknowledgement avoids opaque no-cors "success".
  var payload = JSON.stringify({ type: 'wedding-response', requestId: requestId, ok: ok, emailStatus: emailStatus }).replace(/</g, '\\u003c');
  var destination = JSON.stringify(origin).replace(/</g, '\\u003c');
  return HtmlService.createHtmlOutput('<!doctype html><html><body><script>window.top.postMessage(' + payload + ',' + destination + ');</script></body></html>')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

// Keep request markers for seven days, pruning at most once per day. No guest details
// or row numbers are stored in these markers.
function pruneDedupeKeys_(properties) {
  var now = Date.now(), last = Number(properties.getProperty('RESPONSE_DEDUPE_LAST_CLEANUP')) || 0;
  if (now - last < 24 * 60 * 60 * 1000) return;
  var cutoff = now - 7 * 24 * 60 * 60 * 1000;
  var all = properties.getProperties();
  Object.keys(all).forEach(function(key) {
    if (key.indexOf('RESPONSE_DEDUPE_') === 0 && key !== 'RESPONSE_DEDUPE_LAST_CLEANUP' && Number(all[key]) < cutoff) properties.deleteProperty(key);
  });
  properties.setProperty('RESPONSE_DEDUPE_LAST_CLEANUP', String(now));
}

// Run once to bring earlier answers into line with the choices on the website.
// Only literal old answers are changed; unrelated values and formulas are untouched.
function updateExistingAttendance() {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID') || '1vFlW31srW1Y-NUID5nPAWbvNnkK2LUttqqhWI_r7h5g';
    var sheet = SpreadsheetApp.openById(id).getSheetByName('Guest responses');
    if (!sheet || sheet.getLastRow() < 2) return;
    var attendanceColumn = responseLayout_(sheet).attendance;
    var range = sheet.getRange(2, attendanceColumn, sheet.getLastRow() - 1, 1);
    var values = range.getValues(), formulas = range.getFormulas();
    var replacements = { 'Wouldn’t miss it': 'Yes', 'Hope so': 'Not sure yet', 'Celebrating from afar': 'No' };
    values.forEach(function(row, index) {
      if (!formulas[index][0] && Object.prototype.hasOwnProperty.call(replacements, row[0])) sheet.getRange(index + 2, attendanceColumn).setValue(replacements[row[0]]);
    });
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
}

function doGet() {
  return HtmlService.createHtmlOutput('Wedding response service. Submit your details through the wedding website.');
}


// Detect the original sheet and both compact column orders.
function responseLayout_(sheet, headers) {
  headers = headers || sheet.getRange(1, 1, 1, 17).getValues()[0];
  if (headers[2] === 'Title' && headers[3] === 'First name' && headers[7] === 'Likely attendance') return { compact: true, titleFirst: true, attendance: 8, title: 3, email: 9, confirmation: 10, width: 12 };
  if (headers[6] === 'Likely attendance') return { compact: true, attendance: 7, title: 8, email: 9, confirmation: 10, width: 12 };
  if (headers[11] === 'Likely attendance') return { compact: false, attendance: 12, title: 13, email: 14, confirmation: 15, width: 17 };
  throw new Error('Unexpected attendance column');
}

// Append tracking fields; never change the positions of existing guest data.
function ensureConfirmationColumns_(sheet, layout, headers) {
  headers = headers || sheet.getRange(1, 1, 1, 17).getValues()[0];
  ['Confirmation email', 'Email sent at', 'Email attempts'].forEach(function(label, index) {
    var cell = sheet.getRange(1, layout.confirmation + index);
    var existing = headers[layout.confirmation + index - 1];
    if (!existing) cell.setValue(label).setFontWeight('bold').setBackground('#ead0d0');
    else if (existing !== label) throw new Error('Unexpected confirmation column');
  });
}

function confirmationEmail_(row) {
  var attendance = { 'Wouldn’t miss it': 'Yes', 'Hope so': 'Not sure yet', 'Celebrating from afar': 'No' };
  var answers = [
    ['Title', row[12]], ['First name', row[2]], ['Last name', row[3]],
    ["Spouse or Fiance's Name (if applicable)", row[4]], ['Email Address', row[13]],
    ['Can you attend?', attendance[row[11]] || row[11]]
  ];
  var address = row[7] || row[8] || row[9] || row[10] ?
    [['Street address', row[5]], ['Apartment / suite', row[6]], ['City', row[7]], ['State / region', row[8]], ['ZIP / postal code', row[9]], ['Country', row[10]]] :
    [['Mailing address', row[5]]];
  answers.splice.apply(answers, [5, 0].concat(address));
  var escape = function(value) {
    return String(value || 'Not provided').replace(/[&<>"']/g, function(character) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character];
    });
  };
  var wedding = 'Sunday, June 20, 2027 · Woodbury Jewish Center, NY';
  var note = 'This is your save-the-date response. A formal invitation and final RSVP will follow.';
  var table = answers.map(function(answer) {
    return '<tr><th scope="row" style="padding:12px 0;border-bottom:1px solid #dce5e8;text-align:left;font:normal 13px Arial,sans-serif;color:#496477;width:46%;vertical-align:top">' + escape(answer[0]) + '</th><td style="padding:12px 0 12px 16px;border-bottom:1px solid #dce5e8;font:15px Arial,sans-serif;color:#17334c;vertical-align:top;word-break:break-word">' + escape(answer[1]) + '</td></tr>';
  }).join('');
  return {
    to: row[13],
    subject: 'Sasha & Eytan — Your save-the-date response',
    name: 'Sasha & Eytan',
    body: 'Sasha & Eytan\n' + wedding + '\n\nYour response has been saved.\n\n' + answers.map(function(answer) { return answer[0] + ': ' + (answer[1] || 'Not provided'); }).join('\n') + '\n\n' + note + '\nFor corrections, reply to this email.',
    htmlBody: '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0;padding:24px 12px;background:#f4f7f7"><div style="max-width:560px;margin:auto;padding:32px 24px;background:#fff;border-top:5px solid #b9d9eb;color:#17334c"><h1 style="margin:0 0 12px;font:normal 32px Georgia,serif">Sasha &amp; Eytan</h1><p style="font:13px/1.7 Arial,sans-serif;color:#496477">' + wedding + '</p><h2 style="margin:28px 0 12px;font:normal 23px Georgia,serif">Your response has been saved.</h2><table style="border-collapse:collapse;width:100%;table-layout:fixed">' + table + '</table><p style="margin-top:26px;font:13px/1.7 Arial,sans-serif;color:#496477">' + note + '</p><p style="font:13px/1.7 Arial,sans-serif;color:#496477">For corrections, reply to this email.</p></div></body></html>'
  };
}

// Old deployments may still receive submissions after a sender switch. Save their
// responses, but only the configured wedding account may send confirmations.
function confirmationSenderAllowed_(settings) {
  settings = settings || PropertiesService.getScriptProperties().getProperties();
  var expected = settings.CONFIRMATION_SENDER_EMAIL || 'eytan.sasha.abramowitz@gmail.com';
  var effective = Session.getEffectiveUser().getEmail();
  return !!effective && effective.toLowerCase() === expected.toLowerCase();
}

// Caller holds the script lock. Always use the saved answers, never retry request data.
function sendConfirmationForRow_(sheet, rowNumber, layout, settings) {
  var saved = sheet.getRange(rowNumber, 1, 1, layout.width).getDisplayValues()[0];
  var row = layout.titleFirst ? [saved[0], saved[1], saved[3], saved[4], saved[5], saved[6], '', '', '', '', '', saved[7], saved[2], saved[8], saved[9], saved[10], saved[11]] :
    layout.compact ? saved.slice(0, 6).concat(['', '', '', '', ''], saved.slice(6)) : saved;
  var status = row[14];
  if (status === 'Sent') return 'sent';
  if (!status) return 'not_requested'; // Historical responses are not emailed automatically.
  if (status !== 'Queued' && status !== 'Retry') return 'failed';
  var attempts = Number(row[16]) || 0;
  var tracking = sheet.getRange(rowNumber, layout.confirmation, 1, 3);
  if (attempts >= 3) { tracking.setValues([['Failed', '', attempts]]); return 'failed'; }
  settings = settings || PropertiesService.getScriptProperties().getProperties();
  if (settings.CONFIRMATION_EMAILS_ENABLED !== 'true') return 'queued';
  if (!confirmationSenderAllowed_(settings) || MailApp.getRemainingDailyQuota() < 1) return 'queued';
  // Record the attempt before sending. An interrupted "Sending" row needs owner review,
  // since automatically retrying an ambiguous send could deliver a duplicate email.
  tracking.setValues([['Sending', '', attempts + 1]]);
  SpreadsheetApp.flush();
  try { MailApp.sendEmail(confirmationEmail_(row)); }
  catch (error) {
    tracking.setValues([[attempts + 1 >= 3 ? 'Failed' : 'Retry', '', attempts + 1]]);
    return attempts + 1 >= 3 ? 'failed' : 'queued';
  }
  tracking.setValues([['Sent', new Date(), attempts + 1]]);
  return 'sent';
}

function sendPendingConfirmations() {
  var properties = PropertiesService.getScriptProperties();
  if (properties.getProperty('CONFIRMATION_EMAILS_ENABLED') !== 'true' || !confirmationSenderAllowed_()) return;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    var spreadsheetId = properties.getProperty('SPREADSHEET_ID') || '1vFlW31srW1Y-NUID5nPAWbvNnkK2LUttqqhWI_r7h5g';
    var sheet = SpreadsheetApp.openById(spreadsheetId).getSheetByName('Guest responses');
    if (!sheet || sheet.getLastRow() < 2) return;
    var layout = responseLayout_(sheet);
    ensureConfirmationColumns_(sheet, layout);
    var statuses = sheet.getRange(2, layout.confirmation, sheet.getLastRow() - 1, 1).getDisplayValues();
    var processed = 0;
    for (var index = 0; index < statuses.length && processed < 25; index++) {
      if (statuses[index][0] !== 'Queued' && statuses[index][0] !== 'Retry') continue;
      if (MailApp.getRemainingDailyQuota() < 1) break;
      try { sendConfirmationForRow_(sheet, index + 2, layout); } catch (error) { /* Keep other saved responses processing. */ }
      processed++;
    }
  } finally { lock.releaseLock(); }
}

// Run manually once as the owner. Google will request send-mail and trigger permissions.
function enableConfirmationEmails() {
  if (!confirmationSenderAllowed_()) throw new Error('Sign in as the configured wedding email account to enable confirmations.');
  MailApp.getRemainingDailyQuota();
  var exists = ScriptApp.getProjectTriggers().some(function(trigger) {
    return trigger.getHandlerFunction() === 'sendPendingConfirmations';
  });
  if (!exists) ScriptApp.newTrigger('sendPendingConfirmations').timeBased().everyHours(1).create();
  PropertiesService.getScriptProperties().setProperty('CONFIRMATION_EMAILS_ENABLED', 'true');
}
