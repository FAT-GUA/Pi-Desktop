<div align="center">
  <img src="resources/icon.svg" width="72" alt="Pi logo" />

  # Pi

  **Yerel öncelikli, beşeri ve sosyal bilimler ile günlük araştırma için AI masaüstü çalışma alanı**

  [![License: MIT](https://img.shields.io/github/license/FAT-GUA/Pi-Desktop?style=flat-square&label=License)](./LICENSE)

  [GitHub](https://github.com/FAT-GUA/Pi-Desktop) · [İndir / Releases](https://github.com/FAT-GUA/Pi-Desktop/releases) · [Sorunlar / Issues](https://github.com/FAT-GUA/Pi-Desktop/issues) · [MIT License](./LICENSE)
</div>

## Kısaca

Pi Desktop, uygulama içinde **Pi** adıyla görünen yerel öncelikli bir masaüstü AI çalışma alanıdır: sohbet, projeler, modeller, arşivleme ve bağımsız çalışma zamanı (runtime) etrafında kurulmuştur. Arayüz, oturumlar ve model yapılandırması makinenizde kalır; model istekleri kendi yapılandırdığınız sağlayıcı üzerinden gider. pi oturum biçimi ve `~/.pi/agent` dizin düzeniyle uyumludur.

Bu proje açık kaynak pi masaüstü istemcisi ve pi coding agent ekosisteminden yola çıkıp sonrasında bağımsız bir proje olarak yeniden düzenlenmiştir.

## Öne çıkanlar

- **Sohbet ve projeler**: sabitlenen / sohbetler / projeler / etkin olmak üzere dört bölümlü kenar çubuğu; her bölüm katlanabilir, başlık satırı sabit kalır ve ayrı satır içi arama bulunur.
- **Sohbet deneyimi**: zaman çizelgesi, düşünme ve araç çağrıları, oturum ağacı, Fork, paralel oturumlar, Markdown / kod / KaTeX / Mermaid.
- **Model ve sağlayıcılar**: özel sağlayıcılar, abonelik OAuth, API Key, model açma-kapama; `models.json` uyumluluğu.
- **Bağımsız çalışma zamanı**: uygulama içinden kurulum, sürüm değiştirme ve geri dönüş; sistemdeki global npm'e ihtiyaç duymaz.
- **Arşiv yönetimi**: gün bazlı otomatik arşivleme, toplu geri yükleme / silme.
- **Diğer araçlar**: Skills, istem şablonları, pi eklentileri, dosya paneli, terminal, SSH, telefon bağlantısı.
- **Görünüm ve ayarlar**: açık / koyu tema, beş simge teması, dil seçimi, ayarlarda ortak kaydet / vazgeç akışı.
- **Yerel veri**: oturumlar, modeller ve yapılandırma cihazınızda saklanır; proje içeriği ve kimlik bilgileri yüklenmez.

## İndirme ve kurulum

Sürümler yalnızca bu deponun [GitHub Releases](https://github.com/FAT-GUA/Pi-Desktop/releases) sayfasında yayımlanır. Linux x64 sürümü izole ortam ve gerçek makine testlerinden geçmiştir; Windows / macOS aynı Electron mimarisini kullanır ancak henüz tam gerçek makine doğrulaması yapılmamıştır.

Kaynaktan çalıştırmak için Node.js ≥ 22.19 gerekir:

```bash
git clone https://github.com/FAT-GUA/Pi-Desktop.git
cd Pi-Desktop
npm install
npm run dev
```

```bash
npm run build
npm run package
```

Pi çalışma zamanı uygulama içi **Ayarlar → Runtime** bölümünden kurulabilir; sistemde global npm ile pi kurulu olması gerekmez.

## Geri bildirim

Sorun ve öneriler: [GitHub Issues](https://github.com/FAT-GUA/Pi-Desktop/issues).

## Lisans

Bu proje [MIT License](./LICENSE) ile lisanslanmıştır; orijinal telif ve lisans bildirimleri korunur, arayüz ve özellik geliştirmeleri FAT-GUA tarafından sürdürülür. Ayrıntılar için [NOTICE.md](./NOTICE.md).

Ayrıntılı açıklama (Çince): [README.md](./README.md).
