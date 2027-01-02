<div align="center">
  <img src="resources/icon.svg" width="72" alt="Pi logosu" />

  # Pi

  **Beşeri ve sosyal bilimler araştırmaları ile günlük işler için yerel öncelikli AI masaüstü çalışma alanı**

  [![License: MIT](https://img.shields.io/github/license/FAT-GUA/Pi-Desktop?style=flat-square&label=License)](./LICENSE)

  [GitHub](https://github.com/FAT-GUA/Pi-Desktop) · [İndir / Releases](https://github.com/FAT-GUA/Pi-Desktop/releases) · [Sorunlar / Issues](https://github.com/FAT-GUA/Pi-Desktop/issues) · [MIT License](./LICENSE)
</div>

Ayrıntılı açıklama (Çince): [README.md](./README.md).

## Kısaca

Pi Desktop, uygulama içinde **Pi** adıyla görünen yerel öncelikli bir AI masaüstü çalışma alanıdır: beşeri ve sosyal bilimler araştırmacıları ile günlük ofis işleri için tasarlanmıştır. Bir araştırma sorusunu düşünmekten okuma ve yazmaya, günün somut işlerine kadar her şey sakin, güvenilir ve sizin kontrolünüzdeki bir çalışma alanında yürütülebilir.

Arayüz, oturumlar ve model yapılandırması makinenizde kalır; `~/.pi/agent` dizin düzeni ve pi oturum biçimiyle uyumludur. Model istekleri kendi yapılandırdığınız sağlayıcı üzerinden gider.

## Neden Pi?

**π sonsuz ve tekrar etmeyen bir sayıdır**; keşfi, hayal gücünü ve sonsuz olasılıkları simgeler.

Pi de buradan yola çıkar: beşeri ve sosyal bilimler araştırmaları ile günlük işler arasında bir düşünme ortağı olmayı amaçlar, yalnızca kod üreten bir araç olmayı değil. Bir soru yavaşça açılabilir, bir düşünce çizgisi dallanabilir ve günlük işler düzen içinde yerini bulabilir.

## Öne çıkanlar

- **Oturumlar ve projeler**: sabitlenen oturumlar / sohbetler / projeler / etkin oturumlar olmak üzere dört bölümlü kenar çubuğu; her bölüm katlanabilir, başlık satırı sabit kalır ve ayrı satır içi arama bulunur.
- **Sohbet deneyimi**: zaman çizelgesi, düşünme ve araç çağrıları, oturum ağacı, Fork, çoklu model; Markdown / kod / KaTeX / Mermaid.
- **Model ve sağlayıcılar**: özel sağlayıcılar, abonelik OAuth, API Key, model açma-kapama; `models.json` uyumluluğu.
- **Bağımsız çalışma zamanı**: uygulama içinden açıkça kurulum, yükseltme, sürüm değiştirme ve kaldırma; sistemdeki global npm'e ihtiyaç duymaz.
- **Arşiv yönetimi**: gün bazlı otomatik arşivleme, toplu geri yükleme / silme, arşivlenen projeleri gizleme.
- **Diğer araçlar**: Skills, istem şablonları, pi eklentileri, dosya paneli, gömülü terminal, SSH, telefon bağlantısı.
- **Görünüm ve ayarlar**: açık / koyu tema, beş simge teması, dil seçimi, ortak kaydet / vazgeç akışı, sistem tepsisine küçültme.
- **Yerel veri**: oturumlar, modeller ve yapılandırma cihazınızda saklanır; proje içeriği ve kimlik bilgileri yüklenmez.

## Platform ve indirme

Güncel sürüm **0.1.10**. Sürümler yalnızca bu deponun [GitHub Releases](https://github.com/FAT-GUA/Pi-Desktop/releases) sayfasında yayımlanır. Linux x64 sürümü izole ortam ve gerçek makine testlerinden geçmiştir; Windows / macOS aynı Electron mimarisini kullanır ancak henüz tam gerçek makine doğrulaması yapılmamıştır.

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

Pi çalışma zamanı uygulama içi **Ayarlar → Runtime** bölümünden kurulabilir, yükseltilebilir veya kaldırılabilir; sistemde global npm ile pi kurulu olması gerekmez.

## Geri bildirim ve lisans

Sorun ve öneriler: [GitHub Issues](https://github.com/FAT-GUA/Pi-Desktop/issues).

Bu proje [MIT License](./LICENSE) ile lisanslanmıştır; orijinal telif ve lisans bildirimleri korunur, arayüz ve özellik geliştirmeleri FAT-GUA tarafından sürdürülür. Ayrıntılar için [NOTICE.md](./NOTICE.md).
