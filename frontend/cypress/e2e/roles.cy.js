// Real accounts from backend/seed/load_clean_v7.py. No stubs or generated business data.
const roles = [
  ["ADMIN", "admin@slotsync.vn", "/admin"],
  ["MANAGER", "manager@slotsync.vn", "/manager"],
  ["TEAM_LEAD", "team_lead@slotsync.vn", "/manager"],
  ["HR", "hr@slotsync.vn", "/manager/people"],
  ["EMPLOYEE", "employee@slotsync.vn", "/employee"],
];

function login(email, home) {
  cy.intercept("POST", "**/api/v1/auth/login").as("login");
  cy.visit("/login");
  cy.get("#login-email").type(email);
  cy.env(["testPassword"]).then(({ testPassword = "SlotSync@2027" }) => {
    cy.get("#login-password").type(testPassword, { log: false });
  });
  cy.get('button[type="submit"]').click();
  cy.wait("@login").its("response.statusCode").should("eq", 200);
  cy.location("pathname").should("eq", home);
  cy.get("h1").should("be.visible");
  cy.get(".skeleton", { timeout: 45000 }).should("not.exist");
}

describe("Live API five-role browser acceptance", () => {
  for (const [role, email, home] of roles) {
    it(`${role}: login, role identity, payroll boundary`, () => {
      login(email, home);
      cy.window().then((win) => {
        const headers = { Authorization: `Bearer ${win.localStorage.getItem("slotsync-token")}` };
        cy.request({ url: `${Cypress.expose("apiUrl")}/api/v1/me`, headers, log: false }).its("body.role").should("eq", role);
        cy.request({ url: `${Cypress.expose("apiUrl")}/api/v1/payroll/compensation-terms`, headers, failOnStatusCode: false, log: false })
          .its("status").should("eq", role === "HR" ? 200 : 403);
      });
      cy.get(".banner--danger").should("not.exist");
      cy.screenshot(`${role.toLowerCase()}-desktop`);
      if (["MANAGER", "TEAM_LEAD"].includes(role)) {
        cy.visit("/manager/payroll");
        cy.contains("Không có quyền truy cập chức năng này").should("be.visible");
      } else if (role === "HR") {
        cy.visit("/manager/attendance");
        cy.contains("h1", "Chấm công & bảng công").should("be.visible");
        cy.contains("button", "Nhập máy chấm công (.csv)").should("be.visible");
        cy.visit("/manager/payroll");
        cy.contains("h1", "Bảng lương tháng").should("be.visible");
        cy.get(".banner--danger").should("not.exist");
      }
    });
  }

  it("Employee: mobile schedule and shift swaps use live data without horizontal overflow", () => {
    cy.viewport(390, 844);
    login("employee@slotsync.vn", "/employee");
    cy.contains("h1", "Lịch của tôi").should("be.visible");
    cy.document().then((doc) => expect(doc.documentElement.scrollWidth).to.be.at.most(391));
    cy.screenshot("employee-mobile");
    cy.visit("/employee/swaps");
    cy.get("h1").should("be.visible");
    cy.get(".skeleton", { timeout: 45000 }).should("not.exist");
    cy.get(".banner--danger").should("not.exist");
    cy.screenshot("employee-swaps-mobile");
  });
});
