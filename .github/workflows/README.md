# Deploy na Oracle

O workflow `deploy.yml` publica a branch `main` em `paperr.online` em duas etapas:

1. **build** (runner do GitHub, `ubuntu-latest`): `npm ci` + `npm run build` e envia `dist/` como artefato.
2. **deploy** (runner self-hosted na instância, labels `self-hosted` e `oracle`): baixa o `dist/`,
   atualiza o código em `/opt/paperreader` para o commit publicado, roda `npm ci --omit=dev` só quando
   o `package-lock.json` muda, troca a pasta `dist/` e reinicia o serviço `paperreader`.

O build fica fora da VM porque `npm ci` + Vite esgotavam a memória da instância e derrubavam o runner.
O runner só abre conexões de saída para o GitHub, então a porta 22 não precisa estar aberta para a internet.
Também é possível disparar o deploy manualmente em **Actions → Deploy to Oracle → Run workflow**.

## Runner na instância

Em **Settings → Actions → Runners → New self-hosted runner** (Linux x64), siga os comandos de download e configure:

```bash
./config.sh --url https://github.com/AndrewwBC/paperreader --token <TOKEN> --labels oracle --name oracle-paperreader --replace
sudo ./svc.sh install && sudo ./svc.sh start   # volta sozinho após reboot
```

O usuário do runner precisa ter `sudo` sem senha para `systemctl restart paperreader` e permissão de escrita
em `/opt/paperreader`. A instância precisa de Node.js 22+, npm, git, curl e nginx.

Recomendado em VMs pequenas: 2 GB de swap.

```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

## DNS e HTTPS

```text
@      A      147.15.23.211
www    CNAME  paperr.online.
```

Depois que o DNS propagar, o HTTPS pode ser habilitado com Certbot na instância:

```bash
sudo certbot --nginx -d paperr.online -d www.paperr.online
```
