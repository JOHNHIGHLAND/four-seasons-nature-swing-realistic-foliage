# Four Seasons Nature Swing — Realistic Botanical Foliage & Smooth 60 FPS (v21)

## Nâng cấp lá cây chân thật
1. **Cấu trúc vòm tán phân tầng thực vật (`sampleCanopyDetailed`):**
   - Kết hợp 3 tầng chi tiết (cành lớn -> nhúm lá trung bình -> từng phiến lá nhỏ sắc nét) với rìa tán răng cưa tự nhiên và các khe sáng hẹp giữa các tầng lá.
   - Tính toán pháp tuyến 3D của từng cụm lá (`leafNormalOut`) để tái tạo ánh nắng hắt trên mặt lá (`N dot L`), độ bóng sáp trên bề mặt lá (`Waxy Leaf Specular Sheen`), hốc tối sâu trong lõi tán (`shellExposure`) và ánh sáng xuyên qua phiến lá mỏng (`Subsurface Translucency`).
2. **Hình dáng chiếc lá thực thụ có gân sống lá (`leafSilhouette`):**
   - Từng chiếc lá bay theo gió và lá rụng nằm trên thảm cỏ đều có đầu nhọn, thân lá bầu, đường gân sống lá chạy dọc ở giữa và sắc độ sáng/tối khác nhau giữa 2 nửa phiến lá khi chao lượn.
3. **Dây leo rủ có từng cặp lá mọc đối xứng:** Thay vì vệt màu trơn, dây leo có thân mảnh và từng cặp lá nhỏ mọc hai bên đốt dây.
