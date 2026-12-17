from __future__ import annotations

from pydantic import BaseModel, Field


class RegisterRequest(BaseModel):
    email: str = Field(min_length=5, max_length=255)
    password: str = Field(min_length=6, max_length=128)
    name: str = Field(default="", max_length=60)


class LoginRequest(BaseModel):
    email: str
    password: str


class UserOut(BaseModel):
    id: str
    email: str
    name: str


class AuthResponse(BaseModel):
    token: str
    user: UserOut


class WorkspaceCreate(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    template: str = Field(default="blank", pattern="^(blank|python|c|web)$")
    mode: str = Field(default="cloud", pattern="^(cloud|local)$")


class WorkspaceRename(BaseModel):
    name: str = Field(min_length=1, max_length=60)


class FileWriteRequest(BaseModel):
    path: str
    content: str = ""
    expected_version: str | None = None


class FileCreateRequest(BaseModel):
    path: str
    is_dir: bool = False


class FileRenameRequest(BaseModel):
    path: str
    new_name: str = Field(min_length=1, max_length=255)


class ChatRequest(BaseModel):
    workspace_id: str
    message: str = Field(min_length=1, max_length=8000)
    conversation_id: str | None = None
    context_path: str | None = None
    context_content: str | None = None
    context_selection: str | None = None


class AiTestRequest(BaseModel):
    model: str | None = Field(default=None, max_length=120)
    nonce: str | None = Field(default=None, max_length=40)


class AgentRunRequest(BaseModel):
    workspace_id: str
    message: str = Field(min_length=1, max_length=8000)
    context_path: str | None = None
    context_content: str | None = None


class AgentResumeRequest(BaseModel):
    approve: bool
    call_id: str | None = None


class SyncPresenceRequest(BaseModel):
    device_id: str = Field(min_length=1, max_length=64)
    workspace_id: str | None = Field(default=None, max_length=32)
    file: str | None = Field(default=None, max_length=1024)
    device_name: str | None = Field(default=None, max_length=80)
    platform: str | None = Field(default=None, max_length=20)


class SyncAiSettingsRequest(BaseModel):
    device_id: str = Field(min_length=1, max_length=64)
    base_url: str = Field(default="", max_length=500)
    model: str = Field(default="", max_length=120)
    api_key: str = Field(default="", max_length=400)


class AgentRunAdminRequest(BaseModel):
    workspace_id: str
    message: str = Field(min_length=1, max_length=8000)


class FileRestoreRequest(BaseModel):
    path: str
    snapshot_id: str = Field(min_length=1, max_length=40)
    device_id: str | None = Field(default=None, max_length=64)
    device_name: str | None = Field(default=None, max_length=80)
