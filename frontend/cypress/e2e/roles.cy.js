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
  cy.location("pathname", { timeout: 90000 }).should("eq", home);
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
      cy.viewport(1280, 900);
      cy.screenshot(`${role.toLowerCase()}-desktop`, { capture: "viewport" });
      if (["MANAGER", "TEAM_LEAD"].includes(role)) {
        cy.visit("/manager/payroll");
        cy.contains("Không có quyền truy cập chức năng này").should("be.visible");
      } else if (role === "HR") {
        cy.visit("/manager/attendance");
        cy.contains("h1", "Bảng công tháng").should("be.visible");
        cy.contains("button", "Nhập CSV vân tay").should("be.visible");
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
    cy.screenshot("employee-mobile", { capture: "viewport" });
    cy.visit("/employee/swaps");
    cy.get("h1").should("be.visible");
    cy.get(".skeleton", { timeout: 45000 }).should("not.exist");
    cy.get(".banner--danger").should("not.exist");
    cy.screenshot("employee-swaps-mobile", { capture: "viewport" });
  });

  it("Manager: one scheduling workspace preserves the selected week across review navigation", () => {
    login("manager@slotsync.vn", "/manager");
    cy.get(".sidebar-nav").contains("Lịch làm việc").click();
    cy.contains('button[role="tab"]', "Lịch tuần").click();
    cy.contains("h1", "Lịch tuần").should("be.visible");
    cy.get('button[aria-label="Tuần sau"]').click();
    cy.location("search").should("contain", "week=").then((search) => {
      const week = new URLSearchParams(search).get("week");
      expect(week).to.match(/^\d{4}-\d{2}-\d{2}$/);
      cy.get('nav[aria-label="Quản lý lịch làm việc"]').contains("Bản nháp & công bố").click();
      cy.location("pathname").should("eq", "/manager/drafts");
      cy.location("search").should("contain", `week=${week}`);
      cy.get('.sidebar-nav a[aria-current="page"]').should("have.length", 1).and("contain.text", "Lịch làm việc");
      cy.get('nav[aria-label="Quản lý lịch làm việc"]').contains("Lịch làm việc").click();
      cy.location("pathname").should("eq", "/manager/scheduling");
      cy.location("search").should("contain", `week=${week}`);
    });
    cy.contains("button", "Tuần hiện tại").click();
    cy.get(".skeleton", { timeout: 45000 }).should("not.exist");
    cy.get(".schedule-filters").should("not.have.attr", "open");
    cy.get(".schedule-filters summary").click();
    cy.get('select[aria-label="Lọc theo loại ca"]').select("N");
    cy.get(".schedule-filters summary").should("contain.text", "(1)");
    cy.contains("button", "Xóa bộ lọc").click();
    cy.get('select[aria-label="Lọc theo loại ca"]').should("have.value", "");
    cy.get(".skeleton", { timeout: 45000 }).should("not.exist");
    cy.viewport(1280, 900);
    cy.screenshot("manager-scheduling-desktop", { capture: "viewport" });
    for (const width of [1440, 1280, 1024, 768, 390]) {
      cy.viewport(width, 900);
      cy.document().then((doc) => expect(doc.documentElement.scrollWidth).to.be.at.most(width + 1));
    }
    cy.screenshot("manager-scheduling-mobile", { capture: "viewport" });
  });

  it("Manager: overview details stay accessible through disclosure controls", () => {
    login("manager@slotsync.vn", "/manager");
    cy.get(".disclosure-section").should("have.length", 3).each(($section) => {
      expect($section).not.to.have.attr("open");
    });
    cy.contains("summary", "Khu vực sản xuất").click();
    cy.get('.disclosure-section[open] section[aria-label="Sơ đồ khu vực sản xuất"]').should("be.visible");
    cy.contains("summary", "Khu vực sản xuất").click();
    for (const width of [1440, 1280, 1024, 768, 390]) {
      cy.viewport(width, 900);
      cy.document().then((doc) => expect(doc.documentElement.scrollWidth).to.be.at.most(width + 1));
    }
    cy.screenshot("manager-overview-mobile", { capture: "viewport" });
  });

  it("Employee: request tabs keep all three workflows reachable from one navigation item", () => {
    cy.viewport(390, 844);
    login("employee@slotsync.vn", "/employee");
    cy.get('.mobile-bottom-nav a[aria-label="Yêu cầu của tôi"]').click();
    cy.get('nav[aria-label="Yêu cầu của tôi"]').contains("Tăng ca").click();
    cy.location("pathname").should("eq", "/employee/overtime");
    cy.get('nav[aria-label="Yêu cầu của tôi"]').contains("Đổi & nhượng ca").click();
    cy.location("pathname").should("eq", "/employee/swaps");
    cy.get('.mobile-bottom-nav a[aria-current="page"]').should("have.length", 1).and("have.attr", "aria-label", "Yêu cầu của tôi");
    cy.document().then((doc) => expect(doc.documentElement.scrollWidth).to.be.at.most(391));
    cy.get(".skeleton", { timeout: 45000 }).should("not.exist");
    cy.screenshot("employee-requests-mobile", { capture: "viewport" });
  });

  it("Manager: populated shift cards fit their content and year legend uses the project palette", () => {
    login("manager@slotsync.vn", "/manager");
    cy.window().then((win) => {
      const headers = { Authorization: `Bearer ${win.localStorage.getItem("slotsync-token")}` };
      cy.request({ url: `${Cypress.expose("apiUrl")}/api/v1/schedules`, headers, log: false }).then(({ body }) => {
        const published = body.find((version) => version.status === "PUBLISHED");
        expect(published, "published schedule from the live database").to.exist;
        cy.visit(`/manager/scheduling?view=week&week=${published.week_start}`);
      });
    });
    cy.get(".shift-tile").should("have.length.greaterThan", 0);
    for (const width of [1920, 1440, 1280, 390]) {
      cy.viewport(width, 900);
      cy.get(".shift-tile").each(($tile) => {
        const tile = $tile[0];
        const bounds = tile.getBoundingClientRect();
        for (const child of tile.querySelectorAll(".shift-tile__header, .shift-tile__time, .shift-tile__meta, .shift-tile__status")) {
          expect(child.scrollWidth, child.className).to.be.at.most(child.clientWidth + 1);
          expect(child.getBoundingClientRect().right).to.be.at.most(bounds.right + 1);
        }
      });
      cy.document().then((doc) => expect(doc.documentElement.scrollWidth).to.be.at.most(width + 1));
    }
    cy.viewport(1280, 720);
    cy.screenshot("shift-cards-fixed", { capture: "viewport" });
    cy.contains('button[role="tab"]', "Lịch năm").click();
    cy.get(".fy-cell--n").should("have.length.greaterThan", 0);
    cy.get(".fy-cell--n").first().then(($cell) => {
      const style = $cell[0].ownerDocument.defaultView.getComputedStyle($cell[0]);
      expect(style.color).not.to.eq("rgb(255, 255, 255)");
      cy.get(".shift-chip--n").should("have.css", "background-color", style.backgroundColor);
    });
    cy.get(".quarter-scroll").first().should("have.attr", "tabindex", "0");
    cy.screenshot("year-palette-fixed", { capture: "viewport" });
  });

  it("Manager: draft focuses on outcomes without self-review or algorithm controls", () => {
    login("manager@slotsync.vn", "/manager");
    cy.window().then((win) => {
      const headers = { Authorization: `Bearer ${win.localStorage.getItem("slotsync-token")}` };
      cy.request({ url: `${Cypress.expose("apiUrl")}/api/v1/schedules`, headers, log: false }).then(({ body }) => {
        const draft = body.find((version) => version.status === "DRAFT" || version.status === "REVIEW");
        expect(draft, "existing draft from the live database").to.exist;
        cy.visit(`/manager/drafts/${draft.id}?week=${draft.week_start}`);
      });
    });
    cy.get(".skeleton", { timeout: 45000 }).should("not.exist");
    cy.get(".draft-day").should("have.length.greaterThan", 0);
    cy.get('select[aria-label="Thuật toán tối ưu"]').should("not.exist");
    cy.contains("button", "Gửi duyệt").should("not.exist");
    cy.get("body").should("not.contain.text", "OPTIMAL").and("not.contain.text", "CP-SAT");
    cy.viewport(1280, 720);
    cy.screenshot("draft-outcomes-fixed", { capture: "viewport" });
  });
});
