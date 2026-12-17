---
tags:
  - git
  - ssh
---
按目录切换 SSH key 有两条主流路线：**让 Git 决定用哪把 key**（配置简单、最稳定），或者**让 SSH 自己根据当前目录判断**（对 `scp`、`rsync`、`ansible` 等所有 ssh 客户端都生效）。实际项目里，常常要把这两种做法搭配使用。


| 方案                              | 生效范围       | 依赖            | 适用场景               |
| ------------------------------- | ---------- | ------------- | ------------------ |
| `includeIf` + `core.sshCommand` | Git 仓库所在目录 | Git ≥ 2.13    | 日常开发推荐首选           |
| `Match exec`（ssh config）        | 任意 ssh 客户端 | OpenSSH ≥ 6.5 | 还要跑 scp、rsync、部署脚本 |
| Host 别名                         | 按主机名区分     | 无             | 同一台主机（GitHub）挂多个账号 |

## 方案 A：includeIf + core.sshCommand（推荐）

在`~/.gitconfig` 里按目录加载不同的配置文件
``` shell
[user]
    name = Your Name
    email = you@personal.com
  
[includeIf "gitdir:~/work/"]
    path = ~/.gitconfig-work
    
[includeIf "gitdir:~/oss/"]
    path = ~/.gitconfig-oss
```

然后分别写各自的 key:

```
# ~/.gitconfig-work
[user]
    name = Your Name
    email = you@company.com
    signingKey = ~/.ssh/id_ed25519_work
    
[core]
	sshCommand = ssh -i ~/.ssh/id_ed25519_work -o IdentitiesOnly=yes
```

**注意**
- 默认值必须写在includeIf前面。Git 对单值键是 “后读到的覆盖先读到的”，和 ssh config 的 “先匹配先生效” 正好相反，这是这套配置失效最常见的原因。
- 路径是仓库根目录，`gitdir:~/work/` 结尾的 `/` 必填，表示目录前缀匹配。
- Windows 或大小写敏感场景写 `gitdir/i:`。
- `IdentitiesOnly=yes` 不能省，否则 agent 里已有的 key 会先被尝试，容易触发 “Permission denied (publickey)” 或账号串号。
- 被包含的文件不存在不会报错，可以先写占位。
- 只在 Git 仓库内生效，`scp` 之类不受影响。


### 按 remote 地址匹配（Git ≥ 2.36）
目录结构不规整、或者同一个工具目录里混着公司和私人仓库时，这种方式更省心：

```
[includeIf "hasconfig:remote.*.url:git@github.com:my-company/**"]
    path = ~/.gitconfig-work 

[includeIf "hasconfig:remote.*.url:https://github.com/my-company/**"] 
    path = ~/.gitconfig-work 

[includeIf "hasconfig:remote.*.url:git@github.com:my-name/**"] 
    path = ~/.gitconfig-oss
```

### 单个仓库覆盖
直接的方式，写进 `.git/config`，优先级最高：
```
git config user.name "Your Name" 
git config user.email you@company.com
```

### 加一道保险
`git config --global user.useConfigOnly true`

开启后，缺少 `user.email` 时 Git 直接报错而不是猜一个 `user@hostname.local` 塞进提交历史。配合上面的 includeIf，一旦目录规则漏配，你会在第一次 commit 时立刻发现，而不是几百个提交之后才发现全部作者信息是错的。


### 验证
```
cd ~/work/some-repo 
git config --show-origin --get user.email
```

`--show-origin` 会告诉你这个值来自哪个文件，能一眼看出是全局默认还是 include 生效了


## 方案B: ssh config 的 Match exec（按当前目录）

`~/.ssh/config` 是自上而下匹配、**每个参数取第一个命中的值**，所以 Match 块要放在 `Host *` 前面：

```
Match exec "pwd | grep -q '^/Users/jenux/work/'" 
	IdentityFile ~/.ssh/id_ed25519_work 
	IdentitiesOnly yes 
	
Match exec "pwd | grep -q '^/Users/jenux/oss/'" 
	IdentityFile ~/.ssh/id_ed25519_oss 
	IdentitiesOnly yes 
	
Host * 
	AddKeysToAgent yes 
	UseKeychain yes
```

## 方案 C：同一主机多账号

如果两个 key 都指向 `github.com`，光靠 key 区分不了账号，必须用别名接管 Host：

```
Host github-work 
	HostName github.com 
	User git 
	IdentityFile ~/.ssh/id_ed25519_work 
	IdentitiesOnly yes
```

remote 也要跟着改：`git remote set-url origin git@github-work:org/repo.git`。再配合方案 A，把 `url.insteadOf` 写进对应的 include 文件，就能自动改写，不用手改 remote：

```
[url "git@github-work:"] 
	insteadOf = git@github.com:org-work/
```

### 验证

```
ssh -G github.com | grep -i identityfile # 看 ssh 最终选中的 key 
cd ~/work/some-repo && git config --show-origin --get core.sshCommand 
GIT_SSH_COMMAND="ssh -vv" git ls-remote origin # 看握手时实际用的 key
```

另外记得私钥权限是 `chmod 600`，公钥 `644`，权限太松 ssh 会直接拒绝使用。