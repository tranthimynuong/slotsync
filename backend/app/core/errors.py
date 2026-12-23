import logging
from typing import Any

from fastapi import FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from starlette.exceptions import HTTPException as StarletteHTTPException

logger = logging.getLogger(__name__)


class AppError(Exception):
    """Base structured domain/API error rendered in SlotSync standard envelope."""

    def __init__(
        self,
        code: str,
        message: str,
        status_code: int = status.HTTP_400_BAD_REQUEST,
        details: list[dict[str, Any]] | dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.details = details if details is not None else []


class UnauthorizedError(AppError):
    def __init__(self, message: str = "Phiên đăng nhập không hợp lệ hoặc đã hết hạn.") -> None:
        super().__init__("ERR_UNAUTHORIZED", message, status.HTTP_401_UNAUTHORIZED)


class ForbiddenError(AppError):
    def __init__(self, message: str = "Bạn không có quyền thực hiện thao tác này.") -> None:
        super().__init__("ERR_FORBIDDEN", message, status.HTTP_403_FORBIDDEN)


class NotFoundError(AppError):
    def __init__(self, message: str = "Không tìm thấy tài nguyên yêu cầu.") -> None:
        super().__init__("ERR_NOT_FOUND", message, status.HTTP_404_NOT_FOUND)


class ConflictError(AppError):
    def __init__(
        self,
        message: str = "Dữ liệu đã bị thay đổi bởi thao tác khác. Vui lòng tải lại.",
        code: str = "ERR_CONFLICT",
        details: list[dict[str, Any]] | dict[str, Any] | None = None,
    ) -> None:
        super().__init__(code, message, status.HTTP_409_CONFLICT, details)


class BusinessRuleError(AppError):
    def __init__(
        self,
        code: str,
        message: str,
        details: list[dict[str, Any]] | dict[str, Any] | None = None,
        status_code: int = status.HTTP_422_UNPROCESSABLE_CONTENT,
    ) -> None:
        super().__init__(code, message, status_code, details)


def register_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(AppError)
    async def handle_app_error(_request: Request, exc: AppError) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content={
                "error": {
                    "code": exc.code,
                    "message": exc.message,
                    "details": exc.details,
                }
            },
        )

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(
        _request: Request,
        exc: RequestValidationError,
    ) -> JSONResponse:
        return JSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            content={
                "error": {
                    "code": "ERR_VALIDATION",
                    "message": "Dữ liệu đầu vào không hợp lệ.",
                    "details": [
                        {
                            "loc": list(err.get("loc", [])),
                            "msg": err.get("msg", ""),
                            "type": err.get("type", ""),
                        }
                        for err in exc.errors()
                    ],
                }
            },
        )

    @app.exception_handler(StarletteHTTPException)
    async def handle_http_exception(
        _request: Request,
        exc: StarletteHTTPException,
    ) -> JSONResponse:
        detail_msg = exc.detail if isinstance(exc.detail, str) else "Yêu cầu không hợp lệ."
        return JSONResponse(
            status_code=exc.status_code,
            content={
                "error": {
                    "code": f"ERR_HTTP_{exc.status_code}",
                    "message": detail_msg,
                    "details": [],
                }
            },
        )

    @app.exception_handler(IntegrityError)
    async def handle_integrity_error(
        _request: Request,
        exc: IntegrityError,
    ) -> JSONResponse:
        raw = str(getattr(exc, "orig", exc))
        if "ERR_TIMESHEET_LOCKED" in raw:
            return JSONResponse(
                status_code=status.HTTP_409_CONFLICT,
                content={
                    "error": {
                        "code": "ERR_TIMESHEET_LOCKED",
                        "message": "Kỳ bảng công đã khóa; không thể chỉnh sửa dữ liệu gốc.",
                        "details": [],
                    }
                },
            )
        if "ERR_TIMESHEET_APPROVED" in raw:
            return JSONResponse(
                status_code=status.HTTP_409_CONFLICT,
                content={
                    "error": {
                        "code": "ERR_TIMESHEET_APPROVED",
                        "message": "Kỳ bảng công đã duyệt; cần HR trả về trạng thái Mở trước khi chỉnh sửa.",
                        "details": [],
                    }
                },
            )
        logger.warning("Database integrity error: %s", raw)
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content={
                "error": {
                    "code": "ERR_INTEGRITY_CONFLICT",
                    "message": "Xung đột toàn vẹn dữ liệu (trùng khóa hoặc vi phạm ràng buộc hệ thống).",
                    "details": [],
                }
            },
        )

    @app.exception_handler(SQLAlchemyError)
    async def handle_sqlalchemy_error(
        _request: Request,
        exc: SQLAlchemyError,
    ) -> JSONResponse:
        logger.error("Unhandled SQLAlchemy error: %s", exc)
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={
                "error": {
                    "code": "ERR_DATABASE",
                    "message": "Lỗi truy vấn cơ sở dữ liệu hệ thống. Vui lòng thử lại sau.",
                    "details": [],
                }
            },
        )
