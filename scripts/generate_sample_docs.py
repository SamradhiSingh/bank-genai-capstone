"""
Generates the sample bank documents in sample-docs/ (fictional "Kosha Bank").
Edit the text below to make your team's documents unique, then run:
    pip install reportlab python-docx
    python scripts/generate_sample_docs.py
Each page break here becomes a real page, so RAG citations can point to "document + page".
"""
from pathlib import Path
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, PageBreak
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
import docx
from docx.enum.text import WD_BREAK

OUT = Path(__file__).resolve().parent.parent / "sample-docs"
NEW = OUT / "new-document"
OUT.mkdir(exist_ok=True); NEW.mkdir(exist_ok=True)

# A font with the rupee sign (₹); falls back to "Rs." if none is found
FONT, RS = "Helvetica", "Rs."
for f in ["/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "C:/Windows/Fonts/arial.ttf", "/Library/Fonts/Arial Unicode.ttf"]:
    if Path(f).exists():
        pdfmetrics.registerFont(TTFont("Body", f)); FONT, RS = "Body", "₹"; break

def money(s): return s.replace("₹", RS)

SAVINGS = ("Savings Account Terms and Conditions", [
 [("h", "1. Scope"),
  ("p", "These terms apply to all Kosha Bank savings accounts opened by resident individuals, including the Kosha Classic Savings Account and the Kosha Salary Account. Version 4.2, effective 1 April 2026."),
  ("h", "2. Minimum balance requirement"),
  ("p", "Customers must maintain a Monthly Average Balance (MAB) in their Kosha Classic Savings Account. The MAB is the sum of the closing balances of each day of the month divided by the number of days in that month."),
  ("p", "The required MAB depends on the branch location: metro branches ₹10,000; urban branches ₹5,000; semi-urban branches ₹2,500; rural branches ₹1,000. Kosha Salary Accounts and Basic Savings Bank Deposit (BSBD) accounts have no minimum balance requirement."),
  ("h", "3. Charges for not maintaining the minimum balance"),
  ("p", "If the MAB falls short, a charge of 6% of the shortfall is levied, subject to a maximum of ₹500 per month plus GST for metro and urban branches and ₹250 per month plus GST for semi-urban and rural branches. The charge never makes the balance negative. Customers receive an SMS and email alert before any charge is applied and have one month to restore the balance.")],
 [("h", "4. Interest on savings balances"),
  ("p", "Interest is calculated on the daily closing balance and credited quarterly, in the last week of June, September, December and March."),
  ("p", "Current interest rates: 3.00% per annum on balances up to ₹1,00,000 and 3.50% per annum on the portion of the balance above ₹1,00,000. Rates may change with 30 days' notice on the bank's website."),
  ("h", "5. Account opening"),
  ("p", "A savings account can be opened online or at any branch with an officially valid KYC document (Aadhaar or passport), PAN or Form 60, and a recent photograph. Online accounts are activated after video KYC is completed within 30 days."),
  ("h", "6. Inactive and dormant accounts"),
  ("p", "An account with no customer-initiated transaction for 12 months is marked inactive, and after 24 months it is classified as dormant. A dormant account can be reactivated by visiting any branch with a valid KYC document; there is no reactivation charge.")],
 [("h", "7. Account closure"),
  ("p", "There is no closure charge if an account is closed within 14 days of opening or after 12 months. An account closed between 15 days and 12 months after opening attracts a closure charge of ₹500 plus GST."),
  ("h", "8. Nomination"),
  ("p", "Customers can add, change or cancel a nominee at any time through net banking or at a branch. Kosha Bank recommends nominating at least one person for every account."),
  ("h", "9. Changes to these terms"),
  ("p", "Kosha Bank will give at least 30 days' notice of any change to these terms through SMS, email and the website. Customers who do not accept a change may close their account without any closure charge during the notice period.")],
])

FEES = ("Schedule of Fees and Charges", [
 [("h", "1. Debit cards"),
  ("p", "Kosha Classic Debit Card: annual fee ₹250 plus GST from the second year (first year free). Kosha Platinum Debit Card: annual fee ₹750 plus GST. Card replacement: ₹200 plus GST per card. PIN regeneration through net banking or the app is free; PIN regeneration at a branch costs ₹50."),
  ("h", "2. ATM withdrawals"),
  ("p", "Five free transactions per month (financial and non-financial) at Kosha Bank ATMs. At other banks' ATMs: three free transactions per month in the six metro cities and five elsewhere. Beyond the free limit, each financial transaction costs ₹21 plus GST and each non-financial transaction costs ₹8.50 plus GST.")],
 [("h", "3. International and overseas card transactions"),
  ("p", "Purchases made in a foreign currency, or with an overseas merchant even when billed in rupees, carry a foreign currency mark-up of 3.5% of the transaction amount plus GST."),
  ("p", "ATM cash withdrawals outside India cost ₹150 per withdrawal plus the 3.5% mark-up and GST. A balance enquiry at an ATM outside India costs ₹25 per enquiry. International usage must be enabled in the app before travelling; it is switched off by default."),
  ("h", "4. Fund transfers"),
  ("p", "NEFT and RTGS transfers made online through net banking or the mobile app are free. NEFT at a branch: ₹2 for amounts up to ₹10,000, ₹4 up to ₹1,00,000 and ₹14 up to ₹2,00,000, plus GST. RTGS at a branch: ₹20 for ₹2 lakh to ₹5 lakh and ₹40 above ₹5 lakh, plus GST. IMPS: free up to ₹1,000; ₹5 plus GST per transfer above ₹1,000.")],
 [("h", "5. Cheques"),
  ("p", "The first 25 cheque leaves in a financial year are free. Additional cheque books cost ₹4 per leaf plus GST. A cheque returned for insufficient funds costs ₹500 plus GST per instance. Stop-payment instructions are free through net banking and ₹100 per instruction at a branch."),
  ("h", "6. Alerts and statements"),
  ("p", "SMS alerts: ₹15 plus GST per quarter. Email alerts and e-statements are free. A duplicate physical statement costs ₹100 per statement."),
  ("h", "7. Charges that are always free"),
  ("p", "Account opening, online fund transfers, UPI payments, e-statements, nomination changes and balance enquiries in the mobile app are always free. All charges are subject to GST at the prevailing rate.")],
])

DISPUTE = ("Card Dispute and Unauthorised Transaction Procedure", [
 [("h", "1. Reporting an unauthorised transaction"),
  ("p", "If you notice a card transaction you did not make, block your card immediately in the Kosha Bank app or by calling the 24x7 helpline 1800-200-5555, and report the transaction. Reports can be made at any time of day, including holidays."),
  ("h", "2. Your liability"),
  ("p", "Zero liability: if an unauthorised transaction was caused by a fault of the bank, or by a third-party breach where you report it within 3 working days of receiving the bank's alert, you bear no loss."),
  ("p", "Limited liability: if you report a third-party breach within 4 to 7 working days, your liability is limited to the transaction value or ₹10,000 for Classic cards and ₹25,000 for Platinum cards, whichever is lower. Beyond 7 working days, liability is decided under the bank's board-approved policy.")],
 [("h", "3. Raising a dispute (merchant disputes)"),
  ("p", "For a transaction you made but want to dispute, such as goods not received, a duplicate charge or a wrong amount, raise the dispute within 60 days of the transaction date through the app (Cards > Dispute a transaction) or at a branch. Disputes raised after 60 days cannot be accepted because card network rules do not allow them."),
  ("h", "4. What happens next"),
  ("p", "You receive a dispute reference number immediately. For unauthorised transactions reported in time, a provisional (shadow) credit is given within 10 working days. The bank resolves every dispute within 90 days of the complaint and informs you of the outcome by SMS and email."),
  ("h", "5. Documents needed"),
  ("p", "A signed dispute form (or the in-app form), a copy of the statement or receipt, and any correspondence with the merchant. For fraud cases above ₹50,000 a police complaint copy may be requested."),
  ("h", "6. If you are not satisfied"),
  ("p", "Escalate to the Principal Nodal Officer at nodal.officer@koshabank.example. If the complaint is not resolved within 30 days, you may approach the RBI Ombudsman under the Integrated Ombudsman Scheme.")],
])

LOANS = ("Personal and Home Loan Eligibility Policy", [
 [("h", "1. Personal loan eligibility"),
  ("p", "Salaried applicants: age 21 to 60 years at the end of the loan tenure; minimum net monthly income ₹25,000; at least 2 years of total work experience including 1 year with the current employer."),
  ("p", "Self-employed applicants: age 25 to 65 years; business in operation for at least 3 years; minimum annual income of ₹4,00,000 as per the last income tax return."),
  ("p", "All applicants need a credit score (CIBIL) of 700 or above. The total of all EMIs, including the new loan, must not exceed 50% of the applicant's net monthly income.")],
 [("h", "2. Loan amount, tenure and fees"),
  ("p", "Personal loans range from ₹50,000 to ₹25,00,000 with a tenure of 12 to 60 months. The processing fee is 1.5% of the loan amount (minimum ₹2,500) plus GST. There is no prepayment charge after 12 EMIs have been paid; before that, a 3% foreclosure charge applies on the outstanding principal."),
  ("h", "3. Documents required for a personal loan"),
  ("p", "Identity and address proof (Aadhaar or passport) and PAN; for salaried applicants, salary slips for the last 3 months, bank statements for the last 6 months and Form 16 for the last 2 years; for self-employed applicants, income tax returns for the last 2 years with computation of income, and audited financial statements.")],
 [("h", "4. Home loans"),
  ("p", "Home loans are available for buying, building or renovating a residential property. The bank finances up to 90% of the property value for loans up to ₹30 lakh, 80% for loans between ₹30 lakh and ₹75 lakh, and 75% above ₹75 lakh. Maximum tenure is 30 years or until the borrower turns 70, whichever is earlier."),
  ("h", "5. Decisions"),
  ("p", "Loan decisions are made by authorised credit officers only. The bank's AI assistant can explain this policy but cannot assess, approve or reject any application.")],
])

PRIVACY = ("Privacy Policy", [
 [("h", "1. What we collect"),
  ("p", "Kosha Bank collects identity and contact details (name, address, phone, email), KYC documents, account and transaction data, device and login information, and recordings of calls with our contact centre.")],
 [("h", "2. How we use your data"),
  ("p", "We use your data to open and operate your accounts, to prevent fraud, to meet legal and regulatory obligations, and, with your consent, to tell you about products. We never sell your personal data."),
  ("h", "3. The AI assistant"),
  ("p", "Questions you ask the Kosha Bank AI assistant are processed by AI services hosted in the bank's Microsoft Azure environment. Card numbers, Aadhaar numbers, phone numbers and email addresses are masked before a question is processed or stored. The assistant can read only your own transactions, and only when you ask about them.")],
 [("h", "4. How long we keep data"),
  ("p", "Account and transaction records are kept for 10 years after the account is closed, as required by the Prevention of Money Laundering Act. AI assistant audit logs, which contain masked questions only, are kept for 12 months."),
  ("h", "5. Your rights"),
  ("p", "You can ask to see, correct or update your personal data, and you can withdraw consent for marketing at any time. Write to the Data Protection Officer at privacy@koshabank.example; we respond within 30 days.")],
])

NEW_DOC = ("Fixed Deposit Interest Rates and Rules 2027", [
 [("h", "1. Fixed deposit interest rates (effective 1 January 2027)"),
  ("p", "For deposits below ₹3 crore: 7 days to 45 days: 3.50% per annum; 46 days to 179 days: 5.25%; 180 days to less than 1 year: 6.10%; 1 year to less than 2 years: 6.80%; 2 years to less than 3 years: 7.05%; 3 years to 5 years: 6.90%; above 5 years up to 10 years: 6.60%."),
  ("p", "Senior citizens (60 years and above) receive an additional 0.50% per annum on all tenures. The minimum deposit is ₹5,000.")],
 [("h", "2. Premature withdrawal"),
  ("p", "A fixed deposit can be closed before maturity. Interest is then paid at the rate applicable for the period the deposit actually stayed with the bank, minus a penalty of 1.00%. No penalty applies to deposits closed within 7 days of opening, but no interest is paid on them."),
  ("h", "3. Tax deducted at source"),
  ("p", "TDS is deducted when the total fixed deposit interest in a financial year exceeds ₹40,000 (₹50,000 for senior citizens). Customers with no taxable income can submit Form 15G, or Form 15H if they are senior citizens, to avoid TDS.")],
])

def pdf(path, title, pages):
    styles = getSampleStyleSheet()
    for s in ("Title", "Heading2", "BodyText"): styles[s].fontName = FONT
    styles["BodyText"].leading = 15
    story = [Paragraph(f"Kosha Bank: {title}", styles["Title"]), Spacer(1, 8)]
    for i, page in enumerate(pages):
        for kind, text in page:
            story.append(Paragraph(money(text), styles["Heading2" if kind == "h" else "BodyText"]))
            story.append(Spacer(1, 4))
        if i < len(pages) - 1: story.append(PageBreak())
    SimpleDocTemplate(str(path), pagesize=A4, title=title, author="Kosha Bank (fictional sample)").build(story)

def word(path, title, pages):
    d = docx.Document(); d.add_heading(f"Kosha Bank: {title}", 0)
    for i, page in enumerate(pages):
        for kind, text in page:
            (d.add_heading(text, 2) if kind == "h" else d.add_paragraph(text))
        if i < len(pages) - 1: d.add_paragraph().add_run().add_break(WD_BREAK.PAGE)
    d.save(path)

def txt(path, title, pages):
    parts = []
    for i, page in enumerate(pages):
        lines = ([f"KOSHA BANK: {title.upper()}", ""] if i == 0 else [])
        for kind, text in page: lines += ([text, "-" * len(text)] if kind == "h" else [text, ""])
        parts.append("\n".join(lines))
    path.write_text("\f".join(parts), encoding="utf-8")   # form feed = new page

pdf(OUT / "savings-account-terms.pdf", *SAVINGS)
pdf(OUT / "fees-and-charges-schedule.pdf", *FEES)
pdf(OUT / "card-dispute-procedure.pdf", *DISPUTE)
word(OUT / "loan-eligibility-policy.docx", *LOANS)
txt(OUT / "privacy-policy.txt", *PRIVACY)
pdf(NEW / "fixed-deposit-rates-2027.pdf", *NEW_DOC)
print("written:", *sorted(p.relative_to(OUT) for p in OUT.rglob("*.*")))
