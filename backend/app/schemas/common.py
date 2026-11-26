from typing import TypeVar

from pydantic import BaseModel

T = TypeVar("T")


class ItemsResponse[T](BaseModel):
    items: list[T]


class OkResponse(BaseModel):
    ok: bool = True
