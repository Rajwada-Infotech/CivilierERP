# CRM Work Report — 30 November 2026

Branch: `backend`. 7 commits today, all pushed (`origin/backend` at `5c3b1a358`). A further 15 files (about 5,400 lines) and 4 new test files are **not yet committed** (section 6).

**Checks run today, on the committed work plus the uncommitted work:** web type check clean; the 6 new backend test suites pass (35 tests).

---

## 1. Booking dialog redesign (`/crm/bookings` → open a booking)

*Commits `394249846`, `9b01b1386`.*

### Record card

The dark money band is replaced by one light record card at the top of the dialog:

- **Who and what:** name, status, and chips for overdue milestones and a registered deed; project and unit beneath; Application Form (View / Download) at top right.
- **Money:** one row of equal figures — Grand total (with payment bar), Cleared, On account, Outstanding, and Excess paid when there is one.
- **Journey:** the steps and the "Now" line.
- **Data Review progress:** while the booking is at that stage.

### Each figure shown once

Removed where a second copy wasn't needed:
- Grand total box
- Rate box (flats and villas)
- Money-receipt chip
- Statement Price and Paid
- Parking summary strip
- Payment Plan's Total Price Breakdown and its collected / due header
- Repeated Data Review heading

Project and Unit stay on the Booking tab only while Data Review checks them there.

### Tabs

- **Booking:** a Booking card (details as a property sheet, an area strip, and the rate's working: rate × area = unit value) beside an invoice-style **Price Breakdown** (Item · Base · GST · Total, subtotals, Total Amount).
- **Parking & Extra Charges:** both are tables with a count and total in the header. Actions appear only when changes are allowed. The extra-charge add form is one row.
- **Payment Plan:** one card holding the plan, Edit, "x of y paid" progress, and the schedule table.
- **Bank Details / Civilier Home:** locked records show values as text, with "—" for anything missing, instead of greyed-out inputs.
- **Payment & Invoice:** reordered so action comes first — Booking Amount, On-Account Payments, Money Receipt (only when it has receipts of its own), Invoices, Reminders, then the Statement last.
  - On-Account Payments is a table showing each payment once, with its money receipt and invoice.
  - Tapping a row opens its money receipt.

### Behaviour

- Pinned tab bar and pinned action bar; the action bar sits at the dialog's bottom edge even on short tabs.
- The dialog is wider and no longer jumps between tabs.
- Phone layout: 2-column figures, and single swipeable rows for the tabs and journey.
- Escape closes only the top window (the receipt preview, not the booking).

### Bugs fixed along the way

- **Overpayment shown as unsettled:** money paid over the price showed as "received, not yet settled" (BKG-2026-00165 showed ₹91,000). It now shows as **Excess paid**, less any refund already paid (that ₹91,000 was refunded by CRFD-2026-00032). The Statement reports refunded and refund-in-progress amounts.
- **Sale deed status missing:** the booking detail never received it. Registered bookings were still offered cancellation and parking / extra-charge changes, which the server refused.
- **Wrong GST split:** extra-charge rows in the schedule were split at 18% GST even on GST-exempt bookings.
- **Payment schedule display:**
  - Overdue rows never got their red tint (invalid style).
  - Group rows spanned 7 of 8 columns.
- **Paid Booking Amount:** the card now collapses to one line once paid. Its out-of-date "once Finance approves" message is gone.

## 2. Applications page and preview (`/crm/applications`)

*Commit `a89d132e8`, plus small uncommitted changes.*

### Application preview

Rebuilt in the booking dialog's style:
- **Record card:** Total Value, Rate, Area, Token and Booking.
- **Left column:** Applicant and Property as property sheets, with Token, Source, Broker, Invoices and Notes.
- **Right column:** Price Breakdown, Payment Schedule and Timeline.
- **Action bar:** pinned at the bottom.

### Plot Master and intake

Plot Master page and its dialogs redesigned, in the same commit. Welcome-call intake dialog refreshed.

## 3. Unit Changes — edge cases hardened

*Commit `451c28482`.*

- Application edits blocked while a unit change is Pending, MovingMoney or Failed.
- Buyer attachments copied with co-applicants.
- Cheque bounce mid-transfer:
  - cancels pending transfers
  - deducts held credit
  - unwinds allocations on the target booking
- Submitting is refused when:
  - the buyer was swapped
  - plots or several units are attached
  - the project is outside the user's scope
  - the target unit is already booked
- Retrying the execution is idempotent (no duplicate booking).
- Finance rejection notes are written back to the request.
- Dynamic welcome / application checklists.
- New test suite: `crmUnitChangeEdgeCases.test.js`.

## 4. Booking Amendments — edge cases hardened, UI modernised

*Commit `5c3b1a358`.*

- **Duplicates and races:**
  - duplicate pending edits to the same target are blocked
  - two pending parking adds for the same slot are blocked
  - concurrent approvals return a clean 409
- **Approval rules:** the approver right is enforced; Approval Inbox reject notes are kept.
- **Withdraw:** only the requester, or someone with booking-edit right, can withdraw.
- **Co-applicants:**
  - changes refused once the sale deed is registered
  - removal via an amendment keeps a snapshot
- **List:** sorting, search and date validation.
- Page redesigned. New test suite: `crmBookingAmendments.test.js`.

## 5. Other committed fixes

*Commit `d31ed9a30`.*

- **GRNs (`grns.js`):** a project-scoped user sending a non-numeric or invalid Purchase Order id now gets a clean "Select a Purchase Order of your project" response instead of a bad lookup.
- **Plot Master:** small follow-up polish.

---

## 6. Uncommitted work in progress

Type check clean; 4 new test suites pass.

### Page redesigns

Brokerage, Broker Payments, Customer Bank Details, Loan Tracking, On Account, Resales and Service Tickets — each about 500–1,250 lines changed.

### Server

- **Block filter** on the Brokerage, Bank Details and Loan Summary lists now also matches the unit's block (`COALESCE(um.BlockId, b.BlockId)`). The lists also return Application and Project.
- **Loan Summary:** gets project guards.
- **Villa offers:** a villa is offered only when:
  - every source plot is held by the same owner
  - no other booking, application or active hold has claimed it
  - its plot booking has no pending cancellation or unit change

  Overpaid milestones no longer reduce the plot balance.

### Tests

`crmBrokerage`, `crmCustomerBankDetails`, `crmLoanSummary`, `villaOffers`.

### Shared money band

The dark band becomes a light card on all 13 pages that use it (`payments/parts.tsx`).

### ⚠ Issue to fix before committing

The light band change missed two text styles in `payments/parts.tsx`:
- **`BandNext`** (around line 236) still shows **"Next step: …" in white**, which becomes invisible on the light band. Affects NOC, Possession, Sales Deed, Mutation and others.
- **The band's on-account / refund note** (around lines 546–548) still uses `text-slate-300` / `text-amber-200`, which is barely readable on light.

## 7. Open items

- Fix the two light-band text styles above, then commit the uncommitted work.
- **Wording proposals still waiting for approval:** money receipt line, sent-back box, freeze box, closed-booking line.
- Not yet tested end to end in the booking dialog, because each makes a real change: Verify & Send for Approval, Approve / Reject, the payment form and uploads.
