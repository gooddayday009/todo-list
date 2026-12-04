//! 沿用旧版机器人配置与签名格式。

use base64::{engine::general_purpose::STANDARD, Engine};
use hmac::{Hmac, Mac};
use nsh_core::prelude::*;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Sha256;
use std::time::Duration;

#[derive(Clone, JsObject, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Channel {
    pub platform: String,
    pub enabled: bool,
    pub url: String,
    pub secret: String,
}

fn settings_path() -> Result<std::path::PathBuf, String> {
    Ok(super::database_path()?.with_file_name("settings.json"))
}

pub(super) fn settings() -> Result<Value, String> {
    let path = settings_path()?;
    if !path.exists() { return Ok(json!({})); }
    serde_json::from_slice(&std::fs::read(path).map_err(|e| e.to_string())?).map_err(|_| "通知配置文件损坏".into())
}

fn get() -> Result<Vec<Channel>, String> {
    let settings = settings()?;
    match settings.get("webhook_channels") {
        Some(value) => serde_json::from_value(value.clone()).map_err(|_| "通知配置损坏".into()),
        None => Ok(vec![]),
    }
}

fn validate(channel: &Channel) -> Result<Url, String> {
    let url = Url::parse(channel.url.trim()).map_err(|_| "Webhook 地址格式不正确")?;
    let valid = match channel.platform.as_str() {
        "wecom" => url.host_str() == Some("qyapi.weixin.qq.com") && url.path() == "/cgi-bin/webhook/send" && url.query_pairs().any(|(key, value)| key == "key" && !value.is_empty()),
        "feishu" => url.host_str() == Some("open.feishu.cn") && url.path().starts_with("/open-apis/bot/v2/hook/") && url.path().len() > 23,
        "dingtalk" => url.host_str() == Some("oapi.dingtalk.com") && url.path() == "/robot/send" && url.query_pairs().any(|(key, value)| key == "access_token" && !value.is_empty()),
        _ => false,
    };
    if !valid || url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() || url.port().is_some() || url.fragment().is_some() {
        return Err("请填写所选平台的官方 HTTPS 群机器人 Webhook 地址".into());
    }
    if channel.url.len() > 4096 || channel.secret.len() > 512 { return Err("Webhook 地址或签名密钥过长".into()); }
    Ok(url)
}

fn sign(key: &str, content: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(key.as_bytes()).expect("HMAC 支持任意长度密钥");
    mac.update(content.as_bytes());
    STANDARD.encode(mac.finalize().into_bytes())
}

fn send(channel: &Channel, content: &str) -> Result<(), String> {
    let mut url = validate(channel)?;
    let mut body = match channel.platform.as_str() {
        "feishu" => json!({"msg_type":"text","content":{"text":content}}),
        _ => json!({"msgtype":"text","text":{"content":content}}),
    };
    let secret = channel.secret.trim();
    if !secret.is_empty() {
        match channel.platform.as_str() {
            "feishu" => {
                let timestamp = (super::now_ms() / 1000).to_string();
                body["sign"] = json!(sign(&format!("{timestamp}\n{secret}"), ""));
                body["timestamp"] = json!(timestamp);
            }
            "dingtalk" => {
                let timestamp = super::now_ms().to_string();
                let signature = sign(secret, &format!("{timestamp}\n{secret}"));
                let pairs: Vec<(String, String)> = url.query_pairs().filter(|(key, _)| key != "sign" && key != "timestamp").map(|(key, value)| (key.into_owned(), value.into_owned())).collect();
                url.set_query(None);
                url.query_pairs_mut().extend_pairs(pairs).append_pair("timestamp", &timestamp).append_pair("sign", &signature);
            }
            _ => {}
        }
    }
    let client = reqwest::blocking::Client::builder().timeout(Duration::from_secs(10)).connect_timeout(Duration::from_secs(5)).redirect(reqwest::redirect::Policy::none()).build().map_err(|_| "无法创建通知客户端")?;
    let response = client.post(url).json(&body).send().map_err(|_| "发送失败：网络连接异常或超时")?;
    if !response.status().is_success() { return Err(format!("发送失败：HTTP {}", response.status().as_u16())); }
    let body: Value = response.json().map_err(|_| "机器人响应不是有效 JSON")?;
    let code = match channel.platform.as_str() { "feishu" => body.get("code").or_else(|| body.get("StatusCode")), _ => body.get("errcode") }.and_then(Value::as_i64).ok_or("机器人返回了无法识别的响应")?;
    if code != 0 { return Err(format!("机器人拒绝消息（错误码 {code}）")); }
    Ok(())
}

pub fn notify(titles: Vec<String>, missed: bool) {
    let Ok(channels) = get() else { return };
    let mut text = format!("todo2 待办提醒：{}，共 {} 项\n", if missed { "错过的提醒" } else { "任务到期" }, titles.len());
    for title in titles {
        let line: String = title.chars().take(120).collect();
        if text.len() + line.len() + 5 > 1800 { text.push_str("更多任务请打开 todo2 查看"); break; }
        text.push_str(&format!("• {line}\n"));
    }
    for channel in channels.into_iter().filter(|channel| channel.enabled) {
        let content = text.clone();
        std::thread::spawn(move || { if let Err(error) = send(&channel, &content) { eprintln!("[todo2] 通知失败：{error}"); } });
    }
}

/// 群机器人配置与连接测试。
#[module]
pub struct Webhooks;

#[module]
impl Webhooks {
    /// 读取现有通知配置。
    pub fn get() -> Result<Vec<Channel>, String> { get() }

    /// 保存最多三个平台的配置。
    pub fn save(mut channels: Vec<Channel>) -> Result<(), String> {
        if channels.len() > 3 { return Err("最多配置三个平台".into()); }
        let mut platforms = std::collections::HashSet::new();
        for channel in &mut channels {
            if !platforms.insert(channel.platform.clone()) { return Err("平台不可重复".into()); }
            channel.url = channel.url.trim().to_owned();
            channel.secret = channel.secret.trim().to_owned();
            if channel.enabled || !channel.url.is_empty() { validate(channel)?; }
        }
        let mut value = settings()?;
        value["webhook_channels"] = json!(channels);
        let path = settings_path()?;
        std::fs::write(path, serde_json::to_vec_pretty(&value).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
    }

    /// 向指定平台发送测试消息。
    pub async fn test(channel: Channel) -> Result<(), String> {
        blocking(move || send(&channel, "todo2 待办提醒：这是一条测试通知，群机器人连接正常。"))
            .await.map_err(|e| e.to_string())?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signing_matches_existing_webhook_protocol() {
        assert_eq!(sign("1700000000\nsecret", ""), "fiWS2+gh28DOydAv7hzONH/mDn9+b1Y4Y5ivXWXy8vA=");
        assert_eq!(sign("secret", "1700000000000\nsecret"), "OuzzJR5+xZ4/EYwqtNt6sMYZQMTa/HEGvc9miJe7XzY=");
    }

    #[test]
    fn rejects_non_official_webhook_addresses() {
        for url in ["http://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test", "https://example.com/cgi-bin/webhook/send?key=test", "https://qyapi.weixin.qq.com/cgi-bin/webhook/send"] {
            assert!(validate(&Channel { platform: "wecom".into(), enabled: true, url: url.into(), secret: String::new() }).is_err());
        }
    }
}
