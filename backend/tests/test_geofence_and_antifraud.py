"""Unit & PostgreSQL integration tests for GPS geofence accuracy and anti-fraud Phase 1 & 2."""

from datetime import timedelta
from uuid import uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.database import maintenance_session_factory
from app.core.deps import RequestMeta
from app.core.errors import BusinessRuleError
from app.core.time import now_utc
from app.models.enums import EmployeeStatus, UserRole
from app.models.hr import Employee, Team
from app.models.identity import User
from app.scheduling.attendance_antifraud import (
    GpsSample,
    evaluate_punch_risk,
    generate_gate_qr_token,
    generate_gate_secret,
    is_ip_in_cidrs,
    verify_gate_qr_token,
)
from app.scheduling.geofence import evaluate_geofence, polygon_centroid
from app.schemas.attendance import (
    AttendanceGateCreate,
    EmployeeGeofenceOut,
    EmployeeLocationCheck,
    EmployeePunch,
    GeofenceConfig,
    GeofenceOut,
    GpsConsentAction,
)
from app.viewmodels.attendance_vm import AttendanceViewModel, reset_punch_rate_limiter

# ---- Pure Domain Unit Tests ----


def test_indoor_worker_under_metal_roof_is_not_falsely_rejected() -> None:
    """An employee inside an 80m-wide workshop with 45m indoor GPS accuracy must pass."""
    # ~80m x 100m campus rectangle around (10.7769, 106.7009)
    boundary = [
        (106.7005, 10.7765),
        (106.7013, 10.7765),
        (106.7013, 10.7774),
        (106.7005, 10.7774),
        (106.7005, 10.7765),
    ]
    c_lon, c_lat = polygon_centroid(boundary)
    ev = evaluate_geofence(
        latitude=c_lat,
        longitude=c_lon,
        accuracy_m=45.0,
        center_lat=c_lat,
        center_lon=c_lon,
        radius_m=80,
        max_accuracy_m=100,
        edge_tolerance_m=20,
        boundary=boundary,
    )
    assert ev.allowed is True
    assert ev.status == "INSIDE"
    assert ev.near_boundary is False


def test_gate_edge_tolerance_allows_slight_drift_with_near_boundary_flag() -> None:
    # Center (10.7769, 106.7009), radius 100m, point ~110m north (10m outside) with accuracy 30m -> buffer = min(20, 15) = 15m
    ev = evaluate_geofence(
        latitude=10.77789,
        longitude=106.7009,
        accuracy_m=30.0,
        center_lat=10.7769,
        center_lon=106.7009,
        radius_m=100,
        max_accuracy_m=100,
        edge_tolerance_m=20,
    )
    assert ev.allowed is True
    assert ev.status == "EDGE_TOLERANCE"
    assert ev.near_boundary is True


def test_outside_beyond_tolerance_is_rejected() -> None:
    ev = evaluate_geofence(
        latitude=10.7810,
        longitude=106.7009,
        accuracy_m=20.0,
        center_lat=10.7769,
        center_lon=106.7009,
        radius_m=100,
        max_accuracy_m=100,
        edge_tolerance_m=20,
    )
    assert ev.allowed is False
    assert ev.status == "OUTSIDE"


def test_zero_synthetic_accuracy_is_rejected() -> None:
    ev = evaluate_geofence(
        latitude=10.7769,
        longitude=106.7009,
        accuracy_m=0.0,
        center_lat=10.7769,
        center_lon=106.7009,
        radius_m=100,
        max_accuracy_m=100,
    )
    assert ev.allowed is False
    assert ev.status == "INVALID_ACCURACY"


def test_dynamic_gate_qr_rotation_and_expiry() -> None:
    secret = generate_gate_secret()
    token, expires_at = generate_gate_qr_token("GATE-A", secret, now_epoch=1_700_000_010, window_seconds=30)
    assert expires_at == 1_700_000_040

    ok_now, code = verify_gate_qr_token(token, secret, now_epoch=1_700_000_025, window_seconds=30)
    assert ok_now is True and code == "GATE-A"

    # Still valid within +1 skew window
    ok_skew, _ = verify_gate_qr_token(token, secret, now_epoch=1_700_000_050, window_seconds=30)
    assert ok_skew is True

    # Expired after 2 windows
    ok_expired, _ = verify_gate_qr_token(token, secret, now_epoch=1_700_000_120, window_seconds=30)
    assert ok_expired is False

    # Tampered signature fails
    tampered = token[:-4] + "0000"
    ok_tampered, _ = verify_gate_qr_token(tampered, secret, now_epoch=1_700_000_025, window_seconds=30)
    assert ok_tampered is False


def test_cidr_matching_and_risk_scoring() -> None:
    assert is_ip_in_cidrs("203.162.4.190", ["203.162.4.190/32", "10.0.0.0/8"]) is True
    assert is_ip_in_cidrs("10.24.5.12", ["203.162.4.190/32", "10.0.0.0/8"]) is True
    assert is_ip_in_cidrs("171.244.1.9", ["203.162.4.190/32", "10.0.0.0/8"]) is False

    # Normal indoor punch -> LOW
    low = evaluate_punch_risk(accuracy_m=18.5, near_boundary=False)
    assert low.risk_level == "LOW" and low.risk_score == 0

    # Shared device + exact coord replay + static freeze -> HIGH
    samples = [
        GpsSample(latitude=10.7769, longitude=106.7009, accuracy_m=12.0, timestamp_ms=1000),
        GpsSample(latitude=10.7769, longitude=106.7009, accuracy_m=12.0, timestamp_ms=3000),
    ]
    high = evaluate_punch_risk(
        accuracy_m=12.0,
        near_boundary=False,
        samples=samples,
        exact_coord_replayed=True,
        other_employees_on_device=1,
        off_factory_network=True,
    )
    assert high.risk_level == "HIGH"
    assert high.risk_score >= 70
    assert {"EXACT_COORD_REPLAY", "SAMPLE_STATIC_FREEZE", "SHARED_DEVICE", "OFF_NETWORK"} <= set(high.flags)


def test_production_rejects_default_jwt_secret() -> None:
    from pydantic import ValidationError

    from app.core.config import Settings

    with pytest.raises(ValidationError):
        Settings(app_env="production", jwt_secret_key="dev-only-secret-key-change-in-production-32chars")


# ---- PostgreSQL Integration Tests (rolled back cleanly) ----

engine = maintenance_session_factory().kw["bind"]


@pytest.fixture
def db_ctx():
    reset_punch_rate_limiter()
    with engine.connect() as conn:
        outer = conn.begin()
        try:
            with Session(bind=conn, join_transaction_mode="create_savepoint", expire_on_commit=False) as db:
                tag = uuid4().hex[:10]
                hr = User(id=uuid4(), email=f"{tag}-hr@example.com", role=UserRole.HR, is_active=True, token_version=1)
                emp1_u = User(id=uuid4(), email=f"{tag}-e1@example.com", role=UserRole.EMPLOYEE, is_active=True, token_version=1)
                emp2_u = User(id=uuid4(), email=f"{tag}-e2@example.com", role=UserRole.EMPLOYEE, is_active=True, token_version=1)
                db.add_all([hr, emp1_u, emp2_u])
                db.flush()

                team = Team(code=f"T-{tag[:6]}", name="AntiFraud Team")
                db.add(team)
                db.flush()

                emp1 = Employee(
                    user_id=emp1_u.id,
                    emp_code=f"E1-{tag[:6]}",
                    full_name="Worker One",
                    team_id=team.id,
                    status=EmployeeStatus.ACTIVE,
                )
                emp2 = Employee(
                    user_id=emp2_u.id,
                    emp_code=f"E2-{tag[:6]}",
                    full_name="Worker Two",
                    team_id=team.id,
                    status=EmployeeStatus.ACTIVE,
                )
                db.add_all([emp1, emp2])
                db.flush()
                yield db, hr, emp1_u, emp2_u, emp1, emp2
        finally:
            outer.rollback()
            reset_punch_rate_limiter()


@pytest.mark.integration
def test_employee_geofence_hides_coordinates_and_enforces_qr_and_buddy_punch(db_ctx) -> None:
    db, hr, emp1_u, emp2_u, _emp1, _emp2 = db_ctx
    vm = AttendanceViewModel(db)

    # 1. HR configures geofence with strict Wi-Fi + required dynamic Gate QR
    vm.configure_geofence(
        hr,
        GeofenceConfig(
            name="Xuong Test AntiFraud",
            latitude=10.7769,
            longitude=106.7009,
            radius_m=120,
            max_accuracy_m=80,
            edge_tolerance_m=20,
            allowed_cidrs=["203.162.4.190/32"],
            network_mode="STRICT",
            require_gate_qr=True,
            qr_window_seconds=30,
            boundary=None,
        ),
    )

    # HR sees full coordinates; EMPLOYEE never sees latitude/longitude/boundary/allowed_cidrs
    hr_view = vm.get_geofence_for_actor(hr)
    emp_view = vm.get_geofence_for_actor(emp1_u)
    assert isinstance(hr_view, GeofenceOut)
    assert hr_view.latitude == 10.7769
    assert isinstance(emp_view, EmployeeGeofenceOut)
    assert not hasattr(emp_view, "latitude")
    assert emp_view.require_gate_qr is True

    # 2. Location pre-check detects off-network in STRICT mode
    off_net_meta = RequestMeta(request_id=None, ip_address="171.244.1.1", user_agent="TestPhone/1.0", idempotency_key=None)
    loc_off = vm.check_location(
        emp1_u,
        EmployeeLocationCheck(latitude=10.7769, longitude=106.7009, accuracy_m=15.0),
        meta=off_net_meta,
    )
    assert loc_off.allowed is False
    assert loc_off.on_factory_network is False

    # 3. On factory network, missing QR is blocked
    on_net_meta = RequestMeta(request_id=None, ip_address="203.162.4.190", user_agent="TestPhone/1.0", idempotency_key=None)
    with pytest.raises(BusinessRuleError) as exc_qr:
        vm.punch(
            emp1_u,
            EmployeePunch(event_type="CHECK_IN", latitude=10.7769, longitude=106.7009, accuracy_m=15.0),
            meta=on_net_meta,
        )
    assert exc_qr.value.code == "ERR_GATE_QR_REQUIRED"

    # 4. HR creates gate, generates live QR token -> Worker 1 punches cleanly
    gate = vm.create_gate(hr, AttendanceGateCreate(gate_code="GATE-TEST", name="Cong Chinh"))
    qr = vm.get_gate_qr(hr, gate.id)

    shared_device_id = "dev-shared-phone-123456"
    ev1 = vm.punch(
        emp1_u,
        EmployeePunch(
            event_type="CHECK_IN",
            latitude=10.77691,
            longitude=106.70091,
            accuracy_m=18.0,
            qr_token=qr.qr_token,
            device_id=shared_device_id,
        ),
        meta=on_net_meta,
    )
    assert ev1.gate_id == gate.id
    assert ev1.risk_level == "LOW"
    assert "SHARED_DEVICE" not in ev1.fraud_flags

    # 5. Worker 2 uses the EXACT SAME phone (buddy punching) -> flagged SHARED_DEVICE!
    ev2 = vm.punch(
        emp2_u,
        EmployeePunch(
            event_type="CHECK_IN",
            latitude=10.77692,
            longitude=106.70092,
            accuracy_m=19.0,
            qr_token=qr.qr_token,
            device_id=shared_device_id,
        ),
        meta=on_net_meta,
    )
    assert "SHARED_DEVICE" in ev2.fraud_flags
    assert ev2.risk_score >= 55
    assert ev2.risk_level in {"MEDIUM", "HIGH"}

    # 6. Privacy consent lifecycle (Law 91/2025 Art. 9-10 & Decree 356/2025 Art. 6)
    status_grant = vm.record_gps_consent(
        emp1_u,
        GpsConsentAction(
            granted=True,
            policy_version="2026-12-v1",
            consent_text_snapshot="Dong y xu ly du lieu vi tri nhay cam tai xuong.",
        ),
        meta=on_net_meta,
    )
    assert status_grant.granted is True and status_grant.status == "GRANTED"

    status_withdraw = vm.record_gps_consent(
        emp1_u,
        GpsConsentAction(
            granted=False,
            policy_version="2026-12-v1",
            consent_text_snapshot="Rut lai dong y xu ly du lieu vi tri GPS.",
        ),
        meta=on_net_meta,
    )
    assert status_withdraw.granted is False and status_withdraw.status == "WITHDRAWN"

    with pytest.raises(BusinessRuleError) as exc_consent:
        vm.punch(
            emp1_u,
            EmployeePunch(
                event_type="CHECK_OUT",
                latitude=10.77691,
                longitude=106.70091,
                accuracy_m=18.0,
                qr_token=qr.qr_token,
            ),
            meta=on_net_meta,
        )
    assert exc_consent.value.code == "ERR_GPS_CONSENT_WITHDRAWN"
