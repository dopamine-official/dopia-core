FROM eclipse-temurin:21-jdk AS build
WORKDIR /app
COPY gradlew settings.gradle.kts build.gradle.kts gradle.properties ./
COPY gradle ./gradle
COPY src ./src
RUN ./gradlew --no-daemon bootJar

# Debian-based (glibc) on purpose: the bundled webp encoder does not run on Alpine.
FROM eclipse-temurin:21-jre
WORKDIR /app
COPY --from=build /app/build/libs/*.jar app.jar
EXPOSE 8080
# Exec form so the JVM gets SIGTERM and the 120s graceful shutdown runs.
ENTRYPOINT ["java", "-jar", "app.jar"]
