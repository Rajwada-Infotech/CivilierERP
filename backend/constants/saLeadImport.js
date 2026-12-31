// Bulk lead import (Sales Automation → Leads → Import): the lead fields a file's columns can fill,
// and the column headings each one is recognised by. Headings are compared lowercased with
// spaces, dashes, dots, underscores and stars removed — "Phone Number", "phone_number" and
// "PHONE-NUMBER" are the same. Covers Meta Leads Center, Google Ads lead forms, LinkedIn,
// the property portals and hand-made sheets.

// category groups the fields in the column list; description is the template's field guide.
const IMPORT_FIELDS = [
  { key: "CustomerName", label: "Name", category: "Contact", description: "The person who enquired", required: false, headings: ["full_name", "fullname", "name", "customer name", "customer", "lead name", "contact name"] },
  { key: "FirstName", label: "First name (joins to Name)", category: "Contact", description: "Joined with the last name when there is no full name", required: false, headings: ["first_name", "fname", "given name"] },
  { key: "LastName", label: "Last name (joins to Name)", category: "Contact", description: "Joined with the first name when there is no full name", required: false, headings: ["last_name", "lname", "surname", "family name"] },
  { key: "Mobile", label: "Mobile", category: "Contact", description: "10-digit Indian mobile, or with its country code (+971…). Two numbers in one cell are split", required: true, headings: ["phone_number", "phone", "mobile", "mobile number", "mobile no", "contact number", "contact no", "phone no", "cell", "whatsapp", "user_phone"] },
  { key: "AltMobile", label: "Other mobile", category: "Contact", description: "A second number", required: false, headings: ["alternate number", "alt mobile", "alternate mobile", "secondary phone", "other phone"] },
  { key: "Email", label: "Email", category: "Contact", description: "Email address", required: false, headings: ["email", "email address", "e-mail", "email id", "mail", "user_email"] },
  { key: "CustomerRemarks", label: "Remarks", category: "Enquiry", description: "What the customer said", required: false, headings: ["remarks", "comments", "comment", "message", "notes", "requirement", "query", "description"] },
  { key: "PreferredLocation", label: "Preferred location", category: "Requirement", description: "City or locality they want", required: false, headings: ["city", "location", "preferred location", "locality", "area"] },
  { key: "BhkPreference", label: "BHK", category: "Requirement", description: "Layout wanted, e.g. 3BHK", required: false, headings: ["bhk", "configuration", "unit type", "bedrooms"] },
  { key: "PropertyType", label: "Property type", category: "Requirement", description: "Flat, plot, villa, shop…", required: false, headings: ["property type", "property", "project type"] },
  { key: "BudgetMin", label: "Budget from", category: "Requirement", description: "Rupees, or 50 lakh, 1.2 cr, 50-75 lakh", required: false, headings: ["budget", "budget min", "min budget", "budget from"] },
  { key: "BudgetMax", label: "Budget to", category: "Requirement", description: "Rupees, or 50 lakh, 1.2 cr", required: false, headings: ["budget max", "max budget", "budget to"] },
  { key: "ExternalLeadId", label: "Lead ID (theirs)", category: "Source", description: "The lead's number on the platform or portal", required: false, headings: ["id", "lead id", "leadid", "lead_id", "enquiry id"] },
  { key: "CapturedAt", label: "Received on", category: "Source", description: "Date the enquiry came: DD/MM/YYYY or YYYY-MM-DD. Blank = today", required: false, headings: ["created_time", "created time", "date", "lead date", "enquiry date", "submitted on", "timestamp"] },
  { key: "LeadFormName", label: "Form name", category: "Source", description: "Form they filled in", required: false, headings: ["form_name", "form name", "form"] },
  { key: "SourceCampaignName", label: "Campaign name (theirs)", category: "Source", description: "Campaign name on the platform", required: false, headings: ["campaign_name", "campaign name", "campaign"] },
  { key: "SourceAdName", label: "Ad name (theirs)", category: "Source", description: "Ad name on the platform", required: false, headings: ["ad_name", "ad name", "ad"] },
  { key: "SourcePlacement", label: "Placement / platform", category: "Source", description: "Platform or placement", required: false, headings: ["platform", "placement", "source"] },
];

// A column matched to this is kept in the lead's remarks as "<heading>: <value>" — the default
// for a column no field recognises (a form's own questions, e.g. "which_bhk?"), so nothing the
// customer typed is lost.
const REMARKS_COLUMN = { key: "__remarks", label: "Add to remarks" };

// Columns that are the source's own bookkeeping, not anything the customer said — left out
// rather than added to remarks when nothing else matches them.
const BOOKKEEPING_HEADINGS = ["ad_id", "adset_id", "adset_name", "campaign_id", "form_id", "is_organic", "lead_status", "inbox_url", "is_qualified", "is_quality"];

// Joined into Name, so not a column of their own in the template or the checked rows.
const JOINED_KEYS = ["FirstName", "LastName"];

// What "Fill in their blank details only" may fill on a lead that is already there.
const FILLABLE_KEYS = ["CustomerName", "AltMobile", "Email", "PropertyType", "BhkPreference", "PreferredLocation", "BudgetMin", "BudgetMax"];

// Rows per request — the page sends a big file in parts of this size.
const IMPORT_BATCH = 500;

const headingKey = (h) => String(h || "").toLowerCase().replace(/[\s\-_.*]/g, "");

// Every name a field goes by: its own label first, as the import template heads its columns.
const headingsOf = (f) => [f.label, ...f.headings];

module.exports = { IMPORT_FIELDS, JOINED_KEYS, FILLABLE_KEYS, IMPORT_BATCH, REMARKS_COLUMN, BOOKKEEPING_HEADINGS, headingKey, headingsOf };
