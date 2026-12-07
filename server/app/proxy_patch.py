"""运行时补丁：
1. 修复本机代理 (127.0.0.1 / localhost) 302 跳转触发 curl_cffi SSRF 误报；
2. 拦截被重定向到 Google 登录页 (boq_identityfrontendauthuiserver) 的伪成功响应，
   避免 _batch_execute 返回 400 后在 @running 装饰器里与 _init_lock 死锁 90 秒误报超时。
"""
from __future__ import annotations

_PATCHED = False


def patch_curl_cffi_proxy() -> None:
    global _PATCHED
    if _PATCHED:
        return
    try:
        from curl_cffi import CurlFollow
        from curl_cffi.requests import AsyncSession

        orig_init = AsyncSession.__init__

        def _patched_init(self, *args, **kwargs):
            if kwargs.get("allow_redirects") == CurlFollow.SAFE:
                kwargs["allow_redirects"] = True
            return orig_init(self, *args, **kwargs)

        AsyncSession.__init__ = _patched_init
    except Exception:
        pass

    try:
        import gemini_webapi.client as _client_mod
        from gemini_webapi.exceptions import AuthError

        orig_get_at = _client_mod.get_access_token

        async def _patched_get_access_token(*args, **kwargs):
            res = await orig_get_at(*args, **kwargs)
            bl = str(getattr(res, "build_label", "") or "")
            if "identityfrontendauthui" in bl.lower():
                try:
                    if getattr(res, "client", None):
                        await res.client.close()
                except Exception:
                    pass
                # 若是旧缓存拖累，清掉该 PSID 的本地缓存后用完整 base_cookies 重试一次
                base_cookies = kwargs.get("base_cookies") or (args[0] if args else None)
                if getattr(res, "cookie_source", "") == "Cache" and base_cookies:
                    try:
                        from gemini_webapi.utils.rotate_1psidts import clear_cookies_cache
                        clear_cookies_cache(base_cookies)
                    except Exception:
                        pass
                    res = await orig_get_at(*args, **kwargs)
                    bl = str(getattr(res, "build_label", "") or "")
                    if "identityfrontendauthui" not in bl.lower():
                        return res
                    try:
                        if getattr(res, "client", None):
                            await res.client.close()
                    except Exception:
                        pass
                raise AuthError(
                    "Cookie 已失效（访问 gemini.google.com 被重定向到了 Google 登录页），请在浏览器刷新 gemini.google.com 后重新复制整段 Cookie（含 __Secure-1PSID 与 __Secure-1PSIDTS）"
                )
            return res

        _client_mod.get_access_token = _patched_get_access_token
    except Exception:
        pass

    _PATCHED = True
