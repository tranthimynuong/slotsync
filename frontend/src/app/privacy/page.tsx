import Link from "next/link";

export const metadata = {
  title: "Chính sách bảo vệ dữ liệu cá nhân — SlotSync",
  description:
    "Bản nháp Chính sách bảo vệ dữ liệu cá nhân đối chiếu theo Luật Bảo vệ dữ liệu cá nhân 91/2025/QH15 và Nghị định 356/2025/NĐ-CP.",
};

export default function PrivacyPolicyPage() {
  return (
    <main style={{ maxWidth: 880, margin: "0 auto", padding: "32px 20px 64px", lineHeight: 1.65 }}>
      {/* Căn cứ rà soát: Luật Bảo vệ dữ liệu cá nhân 91/2025/QH15 (hiệu lực 01/01/2026) và Nghị định 356/2025/NĐ-CP. Xóa dòng chú thích bản nháp sau khi pháp chế duyệt. */}
      <div style={{ marginBottom: 20, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
        <Link href="/login" style={{ color: "var(--primary)", fontWeight: 600, textDecoration: "none" }}>
          ← Quay lại đăng nhập
        </Link>
        <span style={{ fontSize: 12.5, color: "var(--text-3)" }}>Phiên bản chính sách: 2026-12-v2</span>
      </div>

      <h1 style={{ fontSize: 28, fontWeight: 700, marginBottom: 8 }}>Chính sách bảo vệ dữ liệu cá nhân (Bản nháp)</h1>
      <p style={{ padding: "10px 14px", borderRadius: 8, background: "rgba(245, 158, 11, 0.12)", fontSize: 13.5, marginBottom: 24 }}>
        <strong>Lưu ý phạm vi đồ án:</strong> Nội dung này được xây dựng dựa trên các trường dữ liệu thực tế trong mã nguồn SlotSync và đối chiếu theo{" "}
        <strong>Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15</strong> cùng <strong>Nghị định 356/2025/NĐ-CP</strong> phục vụ mục đích học tập và
        mô phỏng vận hành nhà máy. Khi triển khai cho doanh nghiệp thật, đơn vị vận hành cần cập nhật thông tin pháp nhân chính thức và nhờ bộ phận
        pháp chế rà soát.
      </p>

      <section style={{ marginBottom: 24 }}>
        <h2 style={{ fontSize: 19, fontWeight: 700, marginBottom: 8 }}>1. Đơn vị vận hành mô phỏng &amp; kênh tiếp nhận</h2>
        <ul>
          <li><strong>Đơn vị vận hành:</strong> Nhóm phát triển đồ án SlotSync (Hệ thống mô phỏng lập lịch &amp; chấm công nhà máy 24/7)</li>
          <li><strong>Địa chỉ khuôn viên mô phỏng:</strong> 01 Võ Văn Ngân, P. Linh Chiểu, TP. Thủ Đức, TP. Hồ Chí Minh</li>
          <li><strong>Đầu mối tiếp nhận yêu cầu về dữ liệu cá nhân:</strong> <code>privacy@slotsync.vn</code> (bộ phận HR / Quản trị hệ thống mô phỏng)</li>
        </ul>
      </section>

      <section style={{ marginBottom: 24 }}>
        <h2 style={{ fontSize: 19, fontWeight: 700, marginBottom: 8 }}>2. Dữ liệu cá nhân thu thập trong hệ thống SlotSync</h2>
        <p style={{ marginBottom: 10 }}>
          SlotSync là hệ thống nội bộ quản lý lập lịch ca, chấm công máy vân tay (<code>DEVICE</code>) và tính lương; hệ thống <strong>không</strong> gắn
          mã theo dõi quảng cáo bên thứ ba (Google Analytics, Facebook Pixel, TikTok Pixel) và <strong>không</strong> thu thập tọa độ GPS hay định vị thiết bị.
        </p>

        <h3 style={{ fontSize: 15.5, fontWeight: 600, marginTop: 12, marginBottom: 6 }}>2.1. Dữ liệu cá nhân cơ bản</h3>
        <ul>
          <li>Thông tin tài khoản và hồ sơ nhân sự: mã nhân viên, họ tên, email công việc, vai trò, tổ/bộ phận, kỹ năng và chứng chỉ công việc.</li>
          <li>Dữ liệu vận hành ca: phân công lịch 3 ca 8 giờ, nguyện vọng ca, đơn nghỉ phép, xác nhận làm thêm giờ, giải trình công và đổi/nhượng ca.</li>
          <li>
            Sự kiện chấm công từ máy vân tay (<code>DEVICE</code>) hoặc tệp CSV do HR nhập: chỉ lưu dấu thời gian chấm công (<code>occurred_at</code>),
            loại sự kiện (<code>event_type</code>: <code>CHECK_IN</code>/<code>CHECK_OUT</code>), mã máy chấm công (<code>device_code</code>) và mã định danh
            sự kiện (<code>external_event_id</code>) để chống nhập trùng. Hệ thống <strong>không</strong> lưu mẫu sinh trắc học vân tay thô (template hay hình ảnh vân tay).
          </li>
          <li>Nhật ký kỹ thuật bảo mật: địa chỉ IP truy cập, chuỗi nhận dạng trình duyệt (User-Agent) và nhật ký kiểm toán thao tác (<code>audit_logs</code>).</li>
        </ul>

        <h3 style={{ fontSize: 15.5, fontWeight: 600, marginTop: 12, marginBottom: 6 }}>
          2.2. Dữ liệu cá nhân nhạy cảm (theo Điều 4 Nghị định 356/2025/NĐ-CP)
        </h3>
        <ul>
          <li>
            <strong>Thông tin tài chính/trả lương (chỉ HR và chính nhân viên xem):</strong> mức lương hợp đồng, phụ cấp, thông tin bảo hiểm, mã số thuế,
            người phụ thuộc và tài khoản nhận lương (nếu được HR cấu hình).
          </li>
          <li>
            <strong>Thông tin xác thực điện tử:</strong> mật khẩu đăng nhập (được băm một chiều bằng Argon2, không lưu dạng văn bản thuần).
          </li>
        </ul>
      </section>

      <section style={{ marginBottom: 24 }}>
        <h2 style={{ fontSize: 19, fontWeight: 700, marginBottom: 8 }}>3. Mục đích xử lý, lưu trữ và bảo vệ dữ liệu</h2>
        <ul>
          <li>
            <strong>Mục đích:</strong> lập lịch 3 ca 8 giờ 24/7 đúng năng lực và định biên, đối soát sự kiện chấm công từ máy vân tay (<code>DEVICE</code>)/CSV,
            tổng hợp bảng công và tính lương theo hợp đồng lao động.
          </li>
          <li>
            <strong>Biện pháp kỹ thuật hiện có trong mã nguồn:</strong> phân quyền chặt 5 vai trò cốt lõi (<code>ADMIN</code>, <code>MANAGER</code>,{" "}
            <code>TEAM_LEAD</code>, <code>HR</code>, <code>EMPLOYEE</code>), bảo mật mức dòng PostgreSQL Row Level Security (RLS) trên toàn bộ bảng, khóa tài khoản
            khi đăng nhập sai nhiều lần, và không lưu mẫu sinh trắc học hay tọa độ GPS.
          </li>
          <li>
            <strong>Nơi lưu trữ:</strong> cơ sở dữ liệu PostgreSQL trên hạ tầng Neon Cloud (AWS <code>ap-southeast-1</code>, Singapore). Lưu dữ liệu người lao động
            của chính tổ chức trên điện toán đám mây áp dụng quy định miễn hồ sơ chuyển dữ liệu xuyên biên giới theo khoản 6 Điều 20 Luật 91/2025/QH15
            (cần đối chiếu lại nếu có xử lý dữ liệu khách hàng bên ngoài).
          </li>
          <li>
            <strong>Thời hạn lưu trữ:</strong> trong suốt thời gian vận hành/đánh giá đồ án và theo thời hạn lưu hồ sơ lao động, kế toán, thuế (tối thiểu 12 tháng
            đối với nhật ký hệ thống <code>audit_logs</code>).
          </li>
        </ul>
      </section>

      <section style={{ marginBottom: 24 }}>
        <h2 style={{ fontSize: 19, fontWeight: 700, marginBottom: 8 }}>4. Quyền của người lao động &amp; thời hạn xử lý yêu cầu</h2>
        <p style={{ marginBottom: 8 }}>
          Theo khoản 1 Điều 4 Luật 91/2025/QH15, bạn có quyền được biết, đồng ý/không đồng ý, xem, chỉnh sửa, yêu cầu xóa, hạn chế xử lý, phản đối xử
          lý, rút lại sự đồng ý và khiếu nại. Bạn có thể trực tiếp theo dõi lịch làm việc, chấm công, bảng lương và yêu cầu cá nhân tại cổng{" "}
          <code>/employee</code>, cập nhật bảo mật tài khoản tại <code>/profile</code> hoặc gửi yêu cầu tới <code>privacy@slotsync.vn</code> (Điều 10 Luật 91/2025/QH15).
        </p>
        <p style={{ marginBottom: 6 }}>Thời hạn giải quyết yêu cầu áp dụng theo Điều 5 Nghị định 356/2025/NĐ-CP:</p>
        <ul>
          <li><strong>Phản hồi và hướng dẫn thủ tục:</strong> tối đa <strong>02 ngày làm việc</strong> cho mọi loại yêu cầu.</li>
          <li><strong>Xem, chỉnh sửa hoặc cung cấp dữ liệu:</strong> <strong>10 ngày</strong> (15 ngày nếu cần bên thứ ba; gia hạn 1 lần tối đa 10 ngày khi phức tạp và có thông báo lý do).</li>
          <li><strong>Rút lại sự đồng ý / hạn chế / phản đối xử lý:</strong> <strong>15 ngày</strong> (20 ngày nếu cần bên thứ ba; gia hạn 1 lần tối đa 15 ngày).</li>
          <li><strong>Xóa dữ liệu:</strong> <strong>20 ngày</strong> (30 ngày nếu cần bên thứ ba; gia hạn 1 lần tối đa 20 ngày).</li>
        </ul>
      </section>

      <section>
        <h2 style={{ fontSize: 19, fontWeight: 700, marginBottom: 8 }}>5. Thông báo khi xảy ra sự cố rò rỉ dữ liệu</h2>
        <p>
          Khi phát sinh vi phạm quy định bảo vệ dữ liệu cá nhân, đơn vị vận hành thực hiện thông báo cho cơ quan chuyên trách bảo vệ dữ liệu cá nhân
          (Bộ Công an) chậm nhất <strong>72 giờ</strong> kể từ khi phát hiện (khoản 1 Điều 23 Luật 91/2025/QH15, Mẫu 08 theo khoản 2 Điều 28 NĐ
          356/2025/NĐ-CP), đồng thời thông báo cho người lao động bị ảnh hưởng trong vòng <strong>72 giờ</strong> đối với các sự cố liên quan đến
          dữ liệu nhạy cảm như thông tin tài chính/tiền lương hoặc xác thực tài khoản (điểm a khoản 1 Điều 29 NĐ 356/2025/NĐ-CP).
        </p>
      </section>
    </main>
  );
}
