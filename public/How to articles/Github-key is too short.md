---
tags:
  - git
  - ssh
---

github 添加key提示: Key is too short. GitHub recommends using ssh-keygen to generate a RSA key of at least 3072 bits.

GitHub 现在拒绝 RSA 小于 3072 位的公钥（2048 位的 `id_rsa` 是常见来源），DSA 更是直接不支持。先确认一下当前 key 的位数：
```
ssh-keygen -lf ~/.ssh/id_rsa
```

输出里的 `(RSA)` 前面那个数字就是位数，大概率是 `2048`。这个 key 只能换掉，没法 “升级” 位数。

## 重新生成
首选 ed25519，更短、更快、安全性够：
```
ssh-keygen -t ed25519 -C "your_email@example.com"
```

如果某些老系统或 CI 只认 RSA，就用 4096 位：
```
ssh-keygen -t rsa -b 4096 -C "your_email@example.com"
```

这里有个容易误判的点：**ed25519 的指纹显示为 256 位，但 GitHub 是接受的**。那条 “至少 3072 位” 的限制只针对 RSA，不代表 ed25519 不合格，不用为此去改回 RSA。

生成时如果沿用 `id_rsa` 这个文件名，旧 key 会被覆盖，记得确认没有别的仓库或 `~/.ssh/config` 还依赖它；不放心就先备份成 `id_rsa.old`。

## 上传公钥
```
pbcopy < ~/.ssh/id_ed25519.pub
```

然后粘贴到 GitHub → Settings → SSH and GPG keys → New SSH key。粘贴的是 `.pub` 文件全文，以 `ssh-ed25519 AAAA...` 开头、邮箱注释结尾，别只复制中间那段。

## 挂到 agent /keychain
macOS 上如果不加进 keychain，每次 pull/push 都要重输密码：

```
ssh-add --apple-use-keychain ~/.ssh/id_ed25519
```

`~/.ssh/config` 里配套写：
```
Host github.com 
    IdentityFile ~/.ssh/id_ed25519 
    IdentitiesOnly yes 
    AddKeysToAgent yes 
    UseKeychain yes
```

## 验证
```
ssh -T git@github.com
```


看到 `Hi <username>! You've successfully authenticated, but GitHub does not provide shell access.` 就通了。

如果仍失败，用 `ssh -Tv git@github.com` 看握手日志里实际加载的是哪个 `Offering public key`，通常能立刻发现是 key 没被加载、还是 config 把旧 key 顶到了前面。
