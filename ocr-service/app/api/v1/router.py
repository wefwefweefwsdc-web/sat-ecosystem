"""The sidecar's whole API surface: two routers where the old app had thirty.

Everything else in backend/app/api/v1/router.py is now Hono (api/src/modules/*). What is left
here is the code that cannot leave Python — the OCR pipeline, and the one course route that
renders a PDF with PyMuPDF before it does anything else.
"""

from fastapi import APIRouter

from app.api.v1.endpoints import course_import, ocr

api_router = APIRouter()

api_router.include_router(ocr.router)
api_router.include_router(course_import.router)
